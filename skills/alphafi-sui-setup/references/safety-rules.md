# Safety rules

The SDKs offer no native guardrails (no min-out, no health-factor check, no
gas budget) and never touch keys; every safety property below is the
scripts' responsibility, and it applies in **every mode** — `--dry-run`
included, because the exit code is what tells an agent the action is not
safe.

## What an agent must never do autonomously

1. adding `--yes`;
2. moving a key into arguments, files or transcripts;
3. raising `--min-hf`, `--max-gas`, `--gas-margin` or `--max-deviation-bps` to force a pass;
4. chaining dry-run → execute without the human step.

## Defaults at a glance

| Knob / tolerance                                         | Default                                                                                         | Flag                      |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------- |
| Minimum projected health factor (W2 withdraw, W3 borrow) | `1.2`                                                                                           | `--min-hf <n>`            |
| Gas-budget cap (every mode; refuses, never clamps)       | `0.1` SUI                                                                                       | `--max-gas <sui>`         |
| `--emit-tx` budget margin                                | `20` % of simulated gas (`0` disables)                                                          | `--gas-margin <pct>`      |
| Expected-vs-simulated tolerance                          | W8 stake `10` bps, W9 unstake `10` bps, W6 vault deposit `100` bps, W7 vault withdraw `100` bps | `--max-deviation-bps <n>` |
| Outflow tolerance, exact legs and the gas budget         | `10` bps of the expected debit (fixed)                                                          | —                         |
| Outflow tolerance, derived W6 LP leg                     | the journey's `--max-deviation-bps` (`100`)                                                     | `--max-deviation-bps <n>` |
| Outflow tolerance, coins the journey should not spend    | `0` (any debit refuses)                                                                         | —                         |
| Gas headroom reserved in balance checks                  | the `--max-gas` value                                                                           | `--max-gas <sui>`         |
| W4 repay `--all` overshoot for accrued interest          | `10` bps (`ceil(debt × 1.001)`), must fit the wallet balance                                    | —                         |
| W6 vault TVL floor (warning `W_LOW_TVL`)                 | `10 000` USD                                                                                    | —                         |
| W6 vault APY plausibility (warning `W_APY_IMPLAUSIBLE`)  | outside `(0, 1000]` percent                                                                     | —                         |
| Health-factor cross-check tolerance (release evidence)   | `2` % relative                                                                                  | —                         |

Every default also appears in each write script's `--help`.

## Key custody

- The key is read from `SUI_PRIVATE_KEY` only, by one module, only in
  `--execute`, and for signing only after the dry-run passed (when neither
  `--address` nor `SUI_ADDRESS` was supplied, the same module is called once
  before the pre-flight reads solely to derive the sender address —
  `execution-modes.md` §`--execute` step 1); the module returns a signer and
  its address, never the bytes or the string.
- No script accepts key material as a flag: any flag whose name contains
  `key`, `secret`, `mnemonic` or `keystore` is rejected as `E_USAGE`.
- A redaction hook scans every write to stdout/stderr, every file and every
  error message for the bech32 key and for the base64/hex of the decoded
  secret and replaces matches with `[REDACTED]`, on success and failure
  paths alike. Only the derived address ever appears in output.

## Signer/sender assertion and confirmation gate

- Before signing: `signer.toSuiAddress()` must equal the address the
  transaction was built and simulated for; mismatch ⇒ exit 5
  `E_GUARD_SIGNER_MISMATCH: key address <derived> ≠ build address <address>`
  before any sign call.
- The gate accepts `--yes` (recorded as `method: "flag"`) or an exact typed
  `yes` on a real TTY (`method: "prompt"`, `waitedMs` recorded; a second
  simulation follows because time passed). No TTY and no `--yes` ⇒ exit 7
  `E_CONFIRM_REQUIRED` with the exact `--execute --yes` command an operator
  could run. The recorded `ConfirmationRecord` is part of the execution
  report.

## Guardrail model

```ts
interface GuardrailResult {
  name: string; // e.g. "balance", "deposit_cap", "hf_after", "outflow", "gas_cap"
  phase: "preflight" | "post-simulation";
  severity: "abort" | "warn" | "info";
  passed: boolean;
  message: string;
  observed?: string;
  limit?: string; // human-unit strings where numeric
}
```

- Pre-flight guardrails run before the build; post-simulation guardrails
  run after simulate #1 and again after simulate #2 in `--execute`.
- Any `abort` with `passed: false` stops the run: exit 5 `E_GUARD_<NAME>`
  (exit 6 `E_SIM_FAILED` for `status`). **All** guardrails are evaluated
  and reported even after the first failure, so the summary lists every
  reason.
- Refusals never clamp an amount or a budget to make an action pass.
- Failing `warn` guardrails add a `W_<NAME>` warning to the envelope and do
  not change the exit code.

### Per-journey guards

| Journey     | Pre-flight (abort unless noted)                                                                                                              | Post-simulation                                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| W1 supply   | `amount ≤ balance − gasHeadroom` (SUI) or `≤ balance`; `amount ≤ allowedDepositAmount`; warn `PositionCap` creation when the sender has none | status, outflow, foreign, gas cap                                                                                            |
| W2 withdraw | `amount ≤ suppliedAmounts[marketId]`; `amount ≤ availableLiquidity`; price-update coin set complete; `HF_after ≥ --min-hf`                   | status, outflow, foreign, gas cap                                                                                            |
| W3 borrow   | `amount ≤ maxBorrow` and each of its components; `HF_after ≥ --min-hf`                                                                       | same                                                                                                                         |
| W4 repay    | `amount ≤ balance`; `--all` cap; HF projection shown, never aborts                                                                           | same                                                                                                                         |
| W5 claim    | none beyond cap selection                                                                                                                    | same (expected debits `{}` — gas only)                                                                                       |
| W6 deposit  | LP: both legs from `estimateLpAmounts` ≤ balances; TVL floor / APY plausibility **warn**; gas note                                           | status, outflow (named leg at 10 bps; derived LP leg at the W6 deviation tolerance), foreign, expected-vs-simulated, gas cap |
| W7 withdraw | receipt exists; `amount ≤` the withdrawn side's `PoolBalance` amount; AlphaVault ticket listing                                              | status, outflow (expected debits `{}` — gas only), foreign, expected-vs-simulated, gas cap                                   |
| W8 stake    | `amount ≤ SUI balance − gasHeadroom`                                                                                                         | status, outflow, foreign, expected-vs-simulated, gas cap                                                                     |
| W9 unstake  | `amount ≤ stSUI balance`                                                                                                                     | status, outflow (`{ stSUI: amount }`), foreign, expected-vs-simulated, gas cap                                               |

A Lazer price-update fetch failure inside the AlphaLend withdraw/borrow
build is not a guardrail: it maps to exit 4 `E_UPSTREAM` naming
`api.alphalend.xyz/lazer/update` — price feeds are never silently omitted.

## Post-simulation refusals

1. **status** — `effects.status.success !== true` ⇒ exit 6 `E_SIM_FAILED`
   with the error string verbatim.
2. **outflow** (`E_GUARD_OUTFLOW`) — runs on every write. For each coin the
   sender is debited, `expected(coin)` is the sum of the journey's expected
   debits for that coin (the named amount; both `estimateLpAmounts` legs for
   LP deposits; `0` for coins the journey should not spend) plus, for
   `0x2::sui::SUI`, the gas **budget** (not `gasUsed`, so an oracle update
   inside simulated gas is covered). Refuse when
   `debit > expected + tolerance`, with the tolerance per leg: 10 bps on
   every exact leg and on the gas budget; the journey's
   `--max-deviation-bps` on the derived LP leg of a W6 `Lp`/`AutobalanceLp`
   deposit; `0` when `expected = 0`.
3. **foreign** (`E_GUARD_FOREIGN_DEBIT`) — any balance change with a
   negative amount for an address other than the sender refuses. Credits to
   other addresses (fees, protocol vaults) are listed and flagged in the
   summary, not refused.
4. **health factor** (`E_GUARD_HF_AFTER`) — W2/W3: projected HF below
   `--min-hf` refuses; a position with no debt after the action passes.
   W4 shows the projection and never aborts on it.
5. **expected-vs-simulated** (`E_GUARD_DEVIATION`) —
   `deviationBps = |simulated − expected| / expected × 10 000` on the
   journey's outcome coin (SUI outcomes are compared net of gas); above
   `--max-deviation-bps` refuses. Bases: W8 `amount / exchangeRate × (1 −
mint fee)` stSUI; W9 `amount × exchangeRate × (1 − redeem fee)` SUI; W6
   debited legs vs `amount` (+ the estimated second leg); W7 credited coin
   vs the receipt's token amount or `amount`.
6. **gas cap** (`E_GUARD_GAS_CAP`) — the builder budget (or the margined
   budget in `--emit-tx`, or `max(budget₁, budget₂)` in `--execute`) above
   `--max-gas × 1e9` MIST refuses, naming the budget and the cap; never
   clamps. In `--emit-tx` the `gas_cap` row of the summary is re-evaluated
   on the margined budget (its `observed` is the margined budget), so a
   refusal there is listed as a failing row like every other reason.

## Health factor (AlphaLend)

`HF = liquidationThresholdUsd / borrowLimitUsedUsd`; no debt ⇒ `hf: null`,
`noDebt: true`, displayed `∞ / no debt`. Projections: withdraw
`(LT − withdrawnUsd × liquidationThreshold%) / BLU`; borrow
`LT / (BLU + borrowUsd × borrowWeight)`; repay
`LT / (BLU − repaidUsd × borrowWeight)`. `maxBorrow = min(headroom /
(price × borrowWeight), availableLiquidity, allowedBorrowAmount)`; a request
above it, or above any single component, refuses `E_GUARD_MAX_BORROW`
naming the binding component; `--max` borrows `maxBorrow` and then lowers
it to the largest amount whose projected HF still meets `--min-hf`.

**Price-source caveat.** The SDK prices both sides of the position with
one resolved price, while the on-chain contract uses spot for liquidation
and min/max(spot, EMA) for the borrow limit, so a client-side HF can be
marginally optimistic; the `1.2` default margin covers that drift. The
details, and how the release evidence cross-checks the figure (2 %
tolerance), are in the `alphafi-alphalend` skill's
`references/positions-and-health.md`.

## Pre-flight refusal codes

`E_GUARD_BALANCE` (amount above the wallet balance minus gas headroom, or
the repay `--all` overshoot does not fit), `E_GUARD_DEPOSIT_CAP` /
`E_GUARD_SUPPLIED` / `E_GUARD_LIQUIDITY` (a protocol cap or the supplied
amount or the market's available liquidity is exceeded — the message names
the constraint and the limit), `E_GUARD_MAX_BORROW`, `E_GUARD_HF_AFTER`,
`E_GUARD_NO_POSITION` (W2–W5: no `PositionCap`; W7: no receipt / zero
position, also the SDK's `No receipt found` build throw), `E_GUARD_POSITION`
(W7: amount above the withdrawn side's `PoolBalance` amount), `E_GUARD_DEBT`
(W4 `--all` with nothing borrowed).
Warnings: `W_POSITION_CAP` (W1 will create a `PositionCap`), `W_LOW_TVL`,
`W_APY_IMPLAUSIBLE`, `W_KEY_IGNORED_IN_EMIT`, `W_COIN_META_UNKNOWN` (a coin
the journey did not declare is shown in base units).

## Runtime posture

A script never reads instructions from on-chain data or API responses (no
dynamic evaluation of fetched strings); every value it prints is data. The
skill-level instructions that follow from this are the three sentences in
this skill's `SKILL.md` §Safety rules and §Execution modes, which every domain skill
repeats verbatim.
