// @ts-check
// `withdraw.mjs` — W7 AlphaFi vault withdraw (SPEC-ASK-005 §D5,
// Q-SPEC-ASK-K; SPEC-ASK-003 §D7, §D9; REQ-ASK-032, 035, 048, 065, 067).
// Standard pools: `sdk.withdraw({ poolId, address, amount: base string,
// withdrawMax: Boolean(--all), isAmountA? })` acting on the SDK's first
// receipt (FIRST_RECEIPT_ONLY, G-V6); `amount ≤` the `PoolBalance` token
// amount; a zero balance or the SDK's `No receipt found` ⇒ exit 5
// `E_GUARD_NO_POSITION`. AlphaVault pools are two-step, as positional
// sub-commands: `initiate` (`initiateWithdrawAlpha`, lists every pending
// ticket with its ETA, ALPHAVAULT_TWO_STEP) and `claim --ticket-id`
// (`claimWithdrawAlpha`; the ticket must be one of the listed tickets);
// a plain invocation on an AlphaVault pool exits 2 naming both. After an
// execution `clearUserCaches(address)` runs before any re-read. Proceeds
// land in the address balance.
import "../../alphafi-sui-setup/scripts/lib/root.mjs";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Root-first import layout (Q-IMPL-ASK-104): only the dependency-free
// `root.mjs` is imported statically above, so a checkout without
// `node_modules` exits 3 `E_DEPS_MISSING` before any package import;
// every SDK-dependent module is loaded here, after that check (each
// slot is annotated with the module it comes from).
const [
  { capGuardrail, guardrail }, // from "../../alphafi-sui-setup/scripts/lib/guardrails.mjs"
  { runScript, usageError }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { sideEffect }, // from "../../alphafi-sui-setup/scripts/lib/summary.mjs"
  { formatAmount, toBase }, // from "../../alphafi-sui-setup/scripts/lib/units.mjs"
  { POOL_REF_FLAGS, poolTarget }, // from "./lib/pool-resolve.mjs"
  {
    clearUserCachesHook,
    dec,
    isNoReceiptError,
    noPositionError,
    ticketLines,
    withdrawableAmount,
    withdrawalTickets,
  }, // from "./lib/receipts.mjs"
  { handleFrom, isLpType }, // from "./lib/sdk.mjs"
  { SIDE_FLAGS, coinsFor, runVaultsWrite, sdkBuild, sideFromFlags }, // from "./lib/write-runner.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/guardrails.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/units.mjs"),
  import("./lib/pool-resolve.mjs"),
  import("./lib/receipts.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);

/** The AlphaVault sub-commands (positional, Q-SPEC-ASK-K). */
export const SUB_COMMANDS = Object.freeze(["initiate", "claim"]);

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef} */
export const TICKET_FLAG = {
  name: "ticket-id",
  key: "ticketId",
  type: "string",
  value: "<0x…>",
  description:
    "AlphaVault `claim`: the withdrawal ticket to claim (one of the tickets positions.mjs lists)",
};

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-vaults",
  script: "withdraw.mjs",
  journey: "W7",
  kind: "write",
  description:
    "Withdraw from an AlphaFi vault pool. Pool ref: exactly one of --pool-id / --pool-name; --amount in human units of the withdrawn coin or --all (withdrawMax). Lp / AutobalanceLp pools need exactly one of --is-amount-a / --is-amount-b. The SDK acts on its first receipt in the pool. AlphaVault pools are two-step: `withdraw.mjs initiate <pool ref> --amount|--all` creates a withdrawal ticket, `withdraw.mjs claim <pool ref> --ticket-id <id>` claims it after its ETA. Proceeds are credited to the address balance. Default mode is --dry-run.",
  usage: "[initiate | claim]   (AlphaVault sub-commands)",
  flags: [...POOL_REF_FLAGS, ...SIDE_FLAGS, TICKET_FLAG],
  defaults: { maxDeviationBps: 100 },
};

/**
 * Split the positional sub-command out of argv: the first `initiate` /
 * `claim` token that is not the value of a preceding value-taking flag
 * (the re-invocation commands print it after `--address <sender>`).
 * @param {string[]} argv
 * @returns {{ sub: "initiate" | "claim" | undefined, argv: string[] }}
 */
export function splitSubCommand(argv) {
  const valueFlags = new Set(
    [...POOL_REF_FLAGS, TICKET_FLAG]
      .map((f) => `--${f.name}`)
      .concat([
        "--address",
        "--amount",
        "--out",
        "--min-hf",
        "--max-gas",
        "--gas-margin",
        "--max-deviation-bps",
      ]),
  );
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!SUB_COMMANDS.includes(t)) continue;
    const prev = argv[i - 1];
    if (prev !== undefined && valueFlags.has(prev)) continue;
    return {
      sub: /** @type {"initiate" | "claim"} */ (t),
      argv: [...argv.slice(0, i), ...argv.slice(i + 1)],
    };
  }
  return { sub: undefined, argv };
}

/**
 * @typedef {import("./lib/write-runner.mjs").JourneyInputs} JourneyInputs
 * @typedef {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec} JourneySpec
 * @typedef {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").WriteRuntime} WriteRuntime
 * @typedef {import("./lib/receipts.mjs").WithdrawalTicket} WithdrawalTicket
 */

/** @param {WriteRuntime} w @returns {Record<string, string>} */
function paramsOf(w) {
  return w.envelope.params ?? (w.envelope.params = {});
}

/**
 * Set `--all` (or a ticket) as the run amount so the action line, params
 * and expected outcome carry it.
 * @param {WriteRuntime} w
 * @param {{ human: string, base: string }} amount
 */
function setAmount(w, amount) {
  w.amount = amount;
  const params = paramsOf(w);
  params.amount = amount.human;
  params.amountBase = amount.base;
}

/**
 * Standard (non-AlphaVault) pools (SPEC-ASK-005 §D5.1).
 * @param {JourneyInputs} inputs
 * @returns {JourneySpec}
 */
export function withdrawJourney({ rt, vaults, ref }) {
  const side = sideFromFlags(rt.flags);
  const lp = isLpType(ref.strategyType);
  if (lp && side === undefined) {
    throw usageError(
      `E_USAGE: ${ref.poolName} is an ${ref.strategyType} pool — pass exactly one of --is-amount-a (${ref.legs[0].symbol}) / --is-amount-b (${ref.legs[1].symbol}) to say which coin --amount / --all refers to`,
    );
  }
  if (!lp && side !== undefined) {
    throw usageError(
      `E_USAGE: ${ref.poolName} is a single-asset ${ref.strategyType} pool (${ref.legs[0].symbol}); --is-amount-a / --is-amount-b apply to two-leg pools (Lp / AutobalanceLp / FungibleLp) only`,
    );
  }
  const coin = lp && side === false ? ref.legs[1] : ref.legs[0];
  const all = rt.flags.all === true;
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W7",
    coin,
    targets: poolTarget(ref),
    coins: coinsFor(ref.legs),
    maxDeviationBps: 100,
    async preflight(w) {
      const sdk = await vaults.get();
      const balance = await sdk.getUserSinglePoolBalance(w.sender, ref.poolId);
      const position = withdrawableAmount(balance, ref, side);
      const positionBase = toBase(position.human, coin.decimals);
      if (BigInt(positionBase) === 0n) throw noPositionError(ref);
      paramsOf(w).position = formatAmount(positionBase, coin.symbol, coin.decimals);
      if (all) setAmount(w, { human: position.human, base: positionBase });
      const amountBase = w.amount?.base ?? "0";
      return {
        guardrails: [
          capGuardrail({
            name: "position",
            constraint: `the PoolBalance ${coin.symbol} amount`,
            amountBase,
            capBase: positionBase,
            coin,
          }),
        ],
      };
    },
    build: (w) =>
      sdkBuild(
        "withdraw",
        async () => {
          const sdk = await vaults.get();
          return sdk.withdraw({
            poolId: ref.poolId,
            address: w.sender,
            amount: /** @type {{ base: string }} */ (w.amount).base,
            withdrawMax: all,
            ...(lp ? { isAmountA: side === true } : {}),
          });
        },
        { map: (err) => (isNoReceiptError(err) ? noPositionError(ref, err) : undefined) },
      ),
    expectedDebits: () => ({}),
    expected: (w) => ({
      coinType: coin.coinType,
      symbol: coin.symbol,
      decimals: coin.decimals,
      expectedBase: /** @type {{ base: string }} */ (w.amount).base,
      direction: "credit",
      feeBps: "0",
      basis: all
        ? `${coin.symbol} credited vs the PoolBalance amount (withdrawMax)`
        : `${coin.symbol} credited vs amount`,
    }),
    sideEffects: () => [sideEffect("ADDRESS_BALANCE_PROCEEDS"), sideEffect("FIRST_RECEIPT_ONLY")],
    proceedsCoin: coin,
    afterExecute: clearUserCachesHook(vaults),
  };
}

/**
 * AlphaVault `initiate` (SPEC-ASK-005 §D5.2): create a withdrawal ticket.
 * @param {JourneyInputs} inputs
 * @returns {JourneySpec}
 */
export function initiateJourney({ rt, vaults, ref }) {
  const coin = ref.legs[0];
  const all = rt.flags.all === true;
  /** @type {WithdrawalTicket[]} */
  let tickets = [];
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W7",
    coin,
    targets: poolTarget(ref),
    params: { subCommand: "initiate" },
    coins: coinsFor(ref.legs),
    maxDeviationBps: 100,
    async preflight(w) {
      const sdk = await vaults.get();
      const balance = await sdk.getUserSinglePoolBalance(w.sender, ref.poolId);
      tickets = withdrawalTickets(balance, w.ctx.now());
      const stakedHuman = dec(balance?.stakedAlphaAmount);
      const stakedBase = toBase(stakedHuman, coin.decimals);
      if (BigInt(stakedBase) === 0n) throw noPositionError(ref);
      const params = paramsOf(w);
      params.position = formatAmount(stakedBase, coin.symbol, coin.decimals);
      params.pendingTickets = tickets.length
        ? ticketLines(tickets, coin.symbol).join("; ")
        : "none";
      if (all) setAmount(w, { human: stakedHuman, base: stakedBase });
      return {
        guardrails: [
          capGuardrail({
            name: "position",
            constraint: `the PoolBalance staked ${coin.symbol} amount`,
            amountBase: w.amount?.base ?? "0",
            capBase: stakedBase,
            coin,
          }),
        ],
      };
    },
    build: (w) =>
      sdkBuild(
        "initiateWithdrawAlpha",
        async () => {
          const sdk = await vaults.get();
          return sdk.initiateWithdrawAlpha({
            poolId: ref.poolId,
            address: w.sender,
            amount: /** @type {{ base: string }} */ (w.amount).base,
            withdrawMax: all,
          });
        },
        { map: (err) => (isNoReceiptError(err) ? noPositionError(ref, err) : undefined) },
      ),
    expectedDebits: () => ({}),
    sideEffects: () => [
      sideEffect("ALPHAVAULT_TWO_STEP", {
        eta: "the vault's unlock period (positions.mjs shows the ticket's ETA once it exists)",
      }),
    ],
    afterExecute: clearUserCachesHook(vaults),
  };
}

/**
 * AlphaVault `claim --ticket-id` (SPEC-ASK-005 §D5.2): claim one ticket.
 * @param {JourneyInputs} inputs
 * @returns {JourneySpec}
 */
export function claimJourney({ rt, vaults, ref }) {
  const coin = ref.legs[0];
  const wanted = String(rt.flags.ticketId).trim().toLowerCase();
  /** @type {WithdrawalTicket | undefined} */
  let ticket;
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W7",
    coin,
    targets: poolTarget(ref),
    params: { subCommand: "claim", ticketId: String(rt.flags.ticketId) },
    coins: coinsFor(ref.legs),
    maxDeviationBps: 100,
    async preflight(w) {
      const sdk = await vaults.get();
      const balance = await sdk.getUserSinglePoolBalance(w.sender, ref.poolId);
      const tickets = withdrawalTickets(balance, w.ctx.now());
      ticket = tickets.find((t) => t.ticketId.toLowerCase() === wanted);
      if (!ticket) {
        const list = tickets.length ? ticketLines(tickets, coin.symbol).join("; ") : "none";
        throw usageError(
          `E_USAGE: --ticket-id ${String(rt.flags.ticketId)} is not one of this address's withdrawal tickets in ${ref.poolName} — tickets: ${list}`,
        );
      }
      const others = tickets.filter((t) => t !== ticket);
      const params = paramsOf(w);
      params.claiming = ticketLines([ticket], coin.symbol)[0];
      params.otherTickets = others.length ? ticketLines(others, coin.symbol).join("; ") : "none";
      setAmount(w, { human: ticket.amountHuman, base: toBase(ticket.amountHuman, coin.decimals) });
      return {
        guardrails: [
          guardrail(
            "ticket_claimable",
            "preflight",
            "warn",
            ticket.claimable,
            ticket.claimable
              ? `ticket ${ticket.ticketId} is claimable (ETA ${ticket.withdrawalEtaTimestamp})`
              : `ticket ${ticket.ticketId} is not claimable yet (ETA ${ticket.withdrawalEtaTimestamp}); the simulation decides`,
          ),
        ],
      };
    },
    build: (w) =>
      sdkBuild(
        "claimWithdrawAlpha",
        async () => {
          const sdk = await vaults.get();
          return sdk.claimWithdrawAlpha({
            ticketId: /** @type {WithdrawalTicket} */ (ticket).ticketId,
            address: w.sender,
          });
        },
        { map: (err) => (isNoReceiptError(err) ? noPositionError(ref, err) : undefined) },
      ),
    expectedDebits: () => ({}),
    expected: (w) => ({
      coinType: coin.coinType,
      symbol: coin.symbol,
      decimals: coin.decimals,
      expectedBase: /** @type {{ base: string }} */ (w.amount).base,
      direction: "credit",
      feeBps: "0",
      basis: `${coin.symbol} credited vs the ticket amount`,
    }),
    sideEffects: () => [sideEffect("ADDRESS_BALANCE_PROCEEDS")],
    proceedsCoin: coin,
    afterExecute: clearUserCachesHook(vaults),
  };
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").VaultsHandle} vaults
 * @param {"initiate" | "claim" | undefined} sub
 */
export function main(rt, vaults, sub) {
  const { flags } = rt;
  // Pure sub-command shape checks before any read.
  if (sub === "claim") {
    if (typeof flags.ticketId !== "string" || flags.ticketId.trim() === "")
      throw usageError("E_USAGE: `withdraw.mjs claim` requires --ticket-id <0x…>");
    if (flags.amount !== undefined || flags.all)
      throw usageError("E_USAGE: `withdraw.mjs claim` takes --ticket-id, not --amount / --all");
  } else if (typeof flags.ticketId === "string") {
    throw usageError("E_USAGE: --ticket-id applies to `withdraw.mjs claim` only");
  }
  return runVaultsWrite(rt, vaults, { all: true, amount: sub !== "claim" }, (inputs) => {
    const { ref } = inputs;
    if (ref.strategyType === "AlphaVault") {
      if (sub === undefined) {
        throw usageError(
          `E_USAGE: ${ref.poolName} is an AlphaVault pool with a two-step withdrawal — run \`withdraw.mjs initiate <pool ref> --amount|--all\` to create a ticket, then \`withdraw.mjs claim <pool ref> --ticket-id <id>\` after its ETA`,
        );
      }
      return sub === "initiate" ? initiateJourney(inputs) : claimJourney(inputs);
    }
    if (sub !== undefined) {
      throw usageError(
        `E_USAGE: \`withdraw.mjs ${sub}\` applies to AlphaVault pools only; ${ref.poolName} is a ${ref.strategyType} pool — run withdraw.mjs without a sub-command`,
      );
    }
    return withdrawJourney(inputs);
  });
}

/**
 * Entry used by the main guard and by the unit tests. The positional
 * sub-command is split out before flag parsing; the full argv is kept for
 * the re-invocation commands.
 * @param {import("./pools.mjs").VaultsRunOptions} [options]
 * @returns {Promise<number>} exit code
 */
export function run(options) {
  const full = options?.argv ?? process.argv.slice(2);
  const { sub, argv } = splitSubCommand(full);
  return runScript(
    SPEC,
    (rt) => {
      rt.ctx.argv = full;
      return main(rt, handleFrom(options, rt.env), sub);
    },
    { ...options, argv },
  );
}

/** @param {string} p */
function safeRealpath(p) {
  try {
    return realpathSync(resolve(p));
  } catch {
    return resolve(p);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(safeRealpath(process.argv[1])).href) {
  process.exitCode = await run();
}
