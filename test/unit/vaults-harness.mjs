// @ts-check
// Non-test helper (no `.test.mjs` suffix, not collected) owned with the
// Chunk 5 test files: runs a REAL `alphafi-vaults` script end to end
// through its exported `run(options)` against the Chunk 0 client stub and
// the alphafi-sdk stub (test/helpers), with captured stdout/stderr, an
// optional scripted TTY and throwaway keys supplied only through `envVars`.
// Nothing here touches the network.
import { normalizeStructTag } from "@mysten/sui/utils";

import {
  captureOutput,
  loadFixture,
  makeAlphafiSdkStub,
  makeClientStub,
  makeSdkStub,
  makeTty,
} from "../helpers/index.mjs";

export const SENDER = "0x" + "a".repeat(64);
export const SUI = "0x2::sui::SUI";
export const SUI_LONG = "0x" + "0".repeat(63) + "2::sui::SUI";
export const NOW = "2026-08-30T10:11:12.000Z";
/** Pool ids from the recorded fixture. */
export const CETUS_SUI_ID = "0xa87297a4a8aa38848955195340ba40ba4eef476d4204c34a9297efcd37c21264";
export const ALPHA_VAULT_ID = "0x06a4922346ae433e9a2fff4db900d760e0cbfdef748f48385f430ef4d042a6f8";
export const CETUS =
  "0x06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS";
export const ALPHA =
  "0xfe3afec26c59e874f3c1d60b8203cb3852d2bb2aa415df9548b8d688e6683f93::alpha::ALPHA";
/** Two synthetic AlphaVault withdrawal ticket ids. */
export const TICKET_PENDING = "0x" + "d1".repeat(32);
export const TICKET_CLAIMABLE = "0x" + "d2".repeat(32);
export const TICKET_FOREIGN = "0x" + "d9".repeat(32);

/**
 * @typedef {import("../helpers/client-stub.mjs").RecordedCall} RecordedCall
 * @typedef {import("../helpers/client-stub.mjs").StubResult} StubResult
 * @typedef {import("../../skills/alphafi-vaults/scripts/lib/sdk.mjs").VaultsHandle} VaultsHandle
 */

/**
 * Load the recorded pools fixture in the shape the SDK returns: the
 * `Map<poolId, PoolData>` (Decimal fields as strings; `apr` with the raw
 * snake_case keys exactly as 2.2.0 hands them out) and the coin-info map.
 * `patch` overrides fields of one pool by name (deep-merged one level).
 * @param {{ patch?: Record<string, any> }} [options]
 */
export async function loadPoolsFixture(options = {}) {
  const fx = await loadFixture("pools-77.json");
  /** @type {Map<string, any>} */
  const pools = new Map();
  for (const p of fx.pools) {
    const patch = options.patch?.[p.poolName];
    const row = patch
      ? { ...p, ...patch, apr: { ...p.apr, ...(patch.apr ?? {}) }, tvl: patch.tvl ?? p.tvl }
      : p;
    pools.set(p.poolId, row);
  }
  /** @type {Map<string, { coinType: string, symbol: string, decimals: number }>} */
  const coins = new Map();
  for (const c of fx.coins) coins.set(normalizeStructTag(c.coinType), c);
  return { fx, pools, coins };
}

/**
 * An injectable `VaultsHandle` over recording stubs: `sdk` results for the
 * `AlphaFiSDK` methods, `context` results for the `StrategyContext`
 * methods (`getPoolIdByPoolName`, `getPoolLabel`), `coins` the coin-info map.
 * @param {{ sdk?: Record<string, StubResult>, context?: Record<string, StubResult>, coins?: Map<string, any> }} [setup]
 */
export function makeVaultsHandle(setup = {}) {
  const sdkStub = makeAlphafiSdkStub(setup.sdk ?? {});
  const ctxStub = makeSdkStub("strategy-context", setup.context ?? {});
  /** @type {VaultsHandle} */
  const handle = {
    async get() {
      return sdkStub.sdk;
    },
    async context() {
      return ctxStub.sdk;
    },
    async coinInfos() {
      return setup.coins ?? new Map();
    },
  };
  return { handle, sdkCalls: sdkStub.calls, contextCalls: ctxStub.calls };
}

/**
 * Run a real script module's `run(options)`.
 * @param {{ run: (options?: any) => Promise<number> }} script
 * @param {string[]} argv
 * @param {{
 *   sdk?: Record<string, StubResult>,
 *   context?: Record<string, StubResult>,
 *   coins?: Map<string, any>,
 *   simulation?: unknown, simulations?: unknown[],
 *   execution?: unknown, getBalance?: StubResult,
 *   envVars?: Record<string, string>,
 *   tty?: { isTTY?: boolean, answers?: string[], stdoutIsTTY?: boolean },
 * }} [setup]
 */
export async function runVaultsScript(script, argv, setup = {}) {
  const sims = setup.simulations ?? [
    setup.simulation ?? (await loadFixture("simulation-14657220.json")),
  ];
  let simCount = 0;
  const { client, calls } = makeClientStub({
    getReferenceGasPrice: { referenceGasPrice: "100" },
    simulateTransaction: () => sims[Math.min(simCount++, sims.length - 1)],
    executeTransaction: setup.execution,
    getBalance: setup.getBalance,
  });
  const { handle, sdkCalls, contextCalls } = makeVaultsHandle({
    sdk: setup.sdk,
    context: setup.context,
    coins: setup.coins,
  });
  const tty = makeTty({ isTTY: setup.tty?.isTTY ?? false, answers: setup.tty?.answers ?? [] });
  let constructed = 0;
  const captured = await captureOutput(async (cap) =>
    script.run({
      argv,
      envVars: setup.envVars ?? {},
      stdout: cap.stdout,
      stderr: cap.stderr,
      stdin: tty.stdin,
      stdoutIsTTY: setup.tty?.stdoutIsTTY ?? setup.tty?.isTTY ?? false,
      cwd: cap.dir,
      now: () => new Date(NOW),
      clientFactory: () => {
        constructed++;
        return client;
      },
      vaults: handle,
    }),
  );
  const json = argv.includes("--json") ? JSON.parse(captured.stdout) : undefined;
  return {
    exitCode: captured.result,
    stdout: captured.stdout,
    stderr: captured.stderr,
    files: captured.files,
    fileContents: captured.fileContents,
    calls,
    sdkCalls,
    contextCalls,
    constructed,
    /** @type {any} */
    envelope: json,
  };
}

/** gRPC getBalance stub: `balanceBase` for every coin (or per-coin map). @param {string | Record<string, string>} balances */
export const balanceOf = (balances) => (/** @type {any} */ o) => {
  const base =
    typeof balances === "string"
      ? balances
      : (balances[o.coinType] ?? balances[normalizeStructTag(o.coinType)] ?? "0");
  return {
    balance: { coinType: o.coinType, balance: base, coinBalance: "0", addressBalance: "0" },
  };
};

/**
 * SDK stub results over the pools fixture: `getPoolsData` answers the
 * V1 subset (as the SDK filters by the requested types), `getPoolLabel`
 * and `getPoolIdByPoolName` answer from the full 99-pool set, plus any
 * `overrides`.
 * @param {{ patch?: Record<string, any>, overrides?: Record<string, StubResult>, context?: Record<string, StubResult> }} [setup]
 */
export async function poolsSdk(setup = {}) {
  const { fx, pools, coins } = await loadPoolsFixture({ patch: setup.patch });
  return {
    fx,
    pools,
    coins,
    sdk: {
      getPoolsData: (/** @type {string[] | undefined} */ types) =>
        new Map([...pools].filter(([, p]) => !types || types.includes(p.strategyType))),
      ...(setup.overrides ?? {}),
    },
    context: {
      getPoolIdByPoolName: (/** @type {string} */ name) =>
        [...pools.values()].find((p) => p.poolName === name)?.poolId,
      getPoolLabel: (/** @type {string} */ id) => {
        const p = pools.get(id);
        return p ? { poolId: id, strategyType: p.strategyType, poolName: p.poolName } : undefined;
      },
      ...(setup.context ?? {}),
    },
  };
}

/**
 * A `UserPortfolioData` over the fixture pools: every v1 pool gets a zero
 * `PoolBalance` of its strategy's shape, `nonZero` overrides by pool name.
 * Decimal fields are strings (every consumer stringifies them).
 * @param {Map<string, any>} pools
 * @param {Record<string, any>} [nonZero]
 * @param {{ netWorth?: string, aggregatedApy?: string, alphaRewardsToClaim?: string }} [totals]
 */
export function portfolioOf(pools, nonZero = {}, totals = {}) {
  /** @type {Map<string, any>} */
  const poolBalances = new Map();
  for (const p of pools.values()) {
    if (nonZero[p.poolName]) {
      poolBalances.set(p.poolId, nonZero[p.poolName]);
      continue;
    }
    if (p.strategyType === "AlphaVault") {
      poolBalances.set(p.poolId, {
        stakedAlphaAmount: "0",
        stakedAlphaUsdValue: "0",
        pendingDeposits: "0",
        withdrawals: [],
        claimableAirdrop: "0",
        totalAirdropClaimed: "0",
      });
    } else if (p.coinType) poolBalances.set(p.poolId, { tokenAmount: "0", usdValue: "0" });
    else poolBalances.set(p.poolId, { tokenAAmount: "0", tokenBAmount: "0", usdValue: "0" });
  }
  return {
    netWorth: totals.netWorth ?? "0",
    aggregatedApy: totals.aggregatedApy ?? "0",
    alphaRewardsToClaim: totals.alphaRewardsToClaim ?? "0",
    poolBalances,
  };
}

/** Two AlphaVault tickets: one pending (ETA in the future vs NOW), one claimable (status 2, ETA past). */
export const TICKETS = [
  {
    ticketId: TICKET_PENDING,
    tokenAmount: "10",
    status: 0,
    withdrawalEtaTimestamp: Date.parse("2026-09-06T00:00:00.000Z"),
  },
  {
    ticketId: TICKET_CLAIMABLE,
    tokenAmount: "2.5",
    status: 2,
    withdrawalEtaTimestamp: Date.parse("2026-08-23T00:00:00.000Z"),
  },
];

/** The AlphaVault `PoolBalance` variant with the two tickets. @param {string} [staked] */
export const alphaVaultBalance = (staked = "100") => ({
  stakedAlphaAmount: staked,
  stakedAlphaUsdValue: "66",
  pendingDeposits: "0",
  withdrawals: TICKETS,
  claimableAirdrop: "0",
  totalAirdropClaimed: "0",
});
