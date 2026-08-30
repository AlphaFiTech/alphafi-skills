# Execution modes

Every write script has exactly three mutually exclusive modes. No mode
flag means `--dry-run`; two mode flags exit 2 before any network call;
`--yes` without `--execute` and `--out` without `--emit-tx` exit 2.

| Mode                  | Purpose                                                                    | Reads the key                               |
| --------------------- | -------------------------------------------------------------------------- | ------------------------------------------- |
| `--dry-run` (default) | simulate and run every guardrail; render the summary; sign/write nothing   | never                                       |
| `--emit-tx`           | dry-run, then write unsigned bytes for an external signer                  | never (a set key ⇒ `W_KEY_IGNORED_IN_EMIT`) |
| `--execute`           | dry-run, confirmation gate, second simulation, sign in-process and execute | yes — only after the dry-run passed         |

Who runs the script decides the mode: an autonomous agent uses
`--emit-tx`; an operator at their own terminal may opt into `--execute`;
anything else stays `--dry-run`. The three sentences every AlphaFi skill
repeats about this are in this skill's `SKILL.md` §Safety rules and §Execution modes.

## Write flags

| Flag                      | Type / default                                              | Meaning                                                                |
| ------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| `--dry-run`               | mode (default)                                              | simulate + guardrails only                                             |
| `--execute`               | mode                                                        | sign and execute in-process                                            |
| `--emit-tx`               | mode                                                        | write bytes file for an external signer                                |
| `--out <path>`            | string; default `./alphafi-tx-<journey>-<UTC ts>.json`      | `--emit-tx` output file                                                |
| `--yes`                   | boolean                                                     | recorded confirmation for `--execute` (never added by an agent)        |
| `--min-hf <n>`            | decimal; default `1.2`                                      | AlphaLend withdraw/borrow threshold                                    |
| `--max-gas <sui>`         | decimal SUI; default `0.1`                                  | gas-budget cap; a larger budget aborts, never clamps                   |
| `--gas-margin <pct>`      | integer; default `20`; `0` disables                         | `--emit-tx` budget margin                                              |
| `--max-deviation-bps <n>` | integer; per-journey default (stake/unstake 10, vaults 100) | expected-vs-simulated tolerance                                        |
| `--amount <human>`        | decimal string                                              | amount in human units; the base conversion is shown in the action line |
| `--all`                   | boolean                                                     | journey-specific maximum                                               |

Common flags on every script: `--help` (usage, flags, environment
variables, exit codes; exit 0 with no network call), `--json`, `--address
<0x…>`, `--quiet` (suppresses stderr progress lines only).

## The write sequence

`client` throughout is the script-side Sui client: one
`new SuiGrpcClient({ network, baseUrl: SUI_RPC_URL })` from `@mysten/sui/grpc`
(2.x) per process, built by `scripts/lib/client.mjs`; the same instance
serves `client.core.getReferenceGasPrice()` (the probe),
`client.core.getBalance({ owner, coinType })`, `tx.build({ client })`,
`client.core.simulateTransaction(...)` and `client.core.executeTransaction(...)`.
The SDK builders never receive it (`sdk-knobs.md`). Whatever the journey, a
builder that throws **or returns `undefined`** is exit 4
`E_UPSTREAM: the SDK failed to build the <journey> transaction — <cause>` —
never a guardrail refusal, except where a journey's reference maps one named
SDK throw to a pre-flight guardrail first (vaults `withdraw.mjs`: `No receipt
found` ⇒ `E_GUARD_NO_POSITION`; stsui `unstake.mjs`: `Insufficient balance …
STSUI` ⇒ `E_GUARD_BALANCE`), both exit 5 with nothing simulated.

1. **Pre-flight reads** with cache bypass: fresh markets / portfolio / pool /
   LST reads; the journey's pre-flight guardrails run here (`safety-rules.md`).
   Any abort ⇒ exit 5, no build.
2. **Build**: the SDK returns an unsigned `Transaction`; the harness
   immediately calls `tx.setSenderIfNotSet(address)` — some SDK writes do
   not set the sender themselves.
3. **Simulate #1**: `tx.build({ client })`, then
   `client.core.simulateTransaction({ transaction, include: { effects: true, balanceChanges: true } })`
   (gRPC; no signer). The builder's gas budget and the reference gas price
   are captured.
4. **Post-simulation guardrails**: status, outflow, foreign debits, health
   factor, expected-vs-simulated, gas cap. Any abort ⇒ exit 5 (6 when the
   simulation itself failed) — nothing is signed, executed or written.
5. **Render** the dry-run summary into the envelope.
6. **Mode dispatch**: `--dry-run` exits 0; `--emit-tx` and `--execute`
   continue as below.

The SDKs' own gas estimators are never called; the gas budget is the
builder's own simulation result (`gasBudgetBuilder`).

## `--emit-tx`

Preconditions: stage 4 passed; **no key is read**. Steps: compute
`gasBudget = gasBudgetBuilder + ceil(simulatedGas × gasMargin / 100)` where
`simulatedGas = computationCost + storageCost − storageRebate` from
simulation #1; assert `gasBudget ≤ --max-gas` (else exit 5
`E_GUARD_GAS_CAP` naming the cap — never clamp); `tx.setGasBudget(gasBudget)`;
build `txBytes` and `txKindBytes`; write the file (mode `0600`):

```ts
interface EmitTxFile {
  schemaVersion: 1;
  journey: string;
  skill: string;
  network: string;
  sender: string;
  params: Record<string, string>; // journey inputs, human + base
  txBytes: string;
  txKindBytes: string; // base64
  gasBudgetBuilder: string;
  gasBudget: string;
  gasMargin: number; // MIST strings, percent
  referenceGasPrice: string;
  gasPaymentPinned: boolean; // true when gasData.payment non-empty
  createdAt: string; // ISO-8601 UTC
  notes: string[]; // time-sensitivity + pinning + margin sentences
}
```

The summary then carries the file path, the recipe
`sui client execute-signed-tx --tx-bytes <txBytes> --signatures <sig>`, the
note that `txKindBytes` is for sponsors/wallets via `Transaction.fromKind`,
and the time-sensitivity sentence: _"These bytes embed the current gas
price, budget (already including the `<gasMargin>` % margin because they
cannot be re-simulated before signing) and any oracle updates; sign
promptly. `gasPaymentPinned` = true means the bytes reference specific gas
coin versions and become stale after any other transaction from this
sender."_ The file name never contains the address.

Observed on mainnet (2026-08-30, SPEC-ASK-007 §D6 item 3, read-only builds
for three public senders): the build **pins one gas coin** —
`gasPaymentPinned: true`, `gasData.payment` = one `{objectId, version,
digest}` — whenever the sender owns `Coin<SUI>` objects, for a sender whose
SUI sits only in Coin objects as much as for one holding both; only a
sender whose SUI sits entirely in the address balance (no Coin objects) gets
an unpinned payment (`[]`) and a build that draws gas from the address
balance. Expect pinned bytes for most wallets: they are invalidated by any
other transaction from the sender, so sign promptly or re-emit.

## `--execute`

Order is normative: **simulate #1 → confirmation gate → simulate #2 →
sign → execute**.

1. The key is read from `SUI_PRIVATE_KEY` by `keys.mjs` only — after the
   dry-run passed (or, when no address was supplied at all, once before the
   pre-flight reads to derive the sender; nothing is signed before the
   gate). Only Ed25519 keys are accepted (`E_KEY_SCHEME`, exit 2, for
   Secp256k1/Secp256r1). `signer.toSuiAddress()` must equal the address
   the transaction was built and simulated for (`E_GUARD_SIGNER_MISMATCH`).
2. **Confirmation gate** — one of: `--yes` (recorded as
   `{ method: "flag", at }`), or an interactive prompt (only when stdin and
   stdout are both TTYs) that shows the dry-run summary and the action line
   and asks `Type "yes" to sign and execute:` — exact `yes` ⇒
   `{ method: "prompt", at, waitedMs }`, anything else ⇒ exit 7. No TTY and
   no `--yes` ⇒ exit 7 `E_CONFIRM_REQUIRED` with the exact `--execute --yes`
   command an operator could run.
3. **Simulate #2** — unless `--yes` was supplied and no prompt wait
   occurred: rebuild (refreshes gas price/budget), simulate again, re-run
   the refusals; failure ⇒ exit 6.
4. **Signed budget**: `budget = max(budget₁, budget₂)`; the gas cap is
   asserted on it before `tx.setGasBudget(budget)`; the transaction is
   rebuilt once more and exactly those bytes are signed
   (`signer.signTransaction(bytes)` → `core.executeTransaction`). A rebuild
   with a lower budget than one already shown to the human is never signed.
5. `ExecutionReport` → envelope; on-chain failure ⇒ exit 8 `E_EXEC_FAILED`
   with the effects error verbatim. After success the journey's
   `afterExecute` hook runs (vaults: cache clear) and the address-balance
   line is printed for withdraw / borrow / claim / vault-withdraw / unstake
   (`address-balance.md`).

```ts
interface ConfirmationRecord {
  method: "flag" | "prompt";
  at: string;
  waitedMs?: number;
  resimulated: boolean;
}
```

## Gas

```ts
interface GasReport {
  referenceGasPrice: string; // MIST
  gasUsed: {
    computationCost: string;
    storageCost: string;
    storageRebate: string;
    nonRefundableStorageFee: string;
  };
  netGasMist: string;
  netGasSui: string; // computation + storage − rebate
  gasBudgetBuilder: string; // tx.getData().gasData.budget after build
  gasBudget: string; // = builder (dry-run/execute) or margined (emit-tx)
  gasMargin: number; // percent; 0 outside emit-tx
  maxGasSui: string;
  withinCap: boolean;
}
```

No margin is applied in `--dry-run` or `--execute`; `gasMargin` is `0`
outside `--emit-tx`.

## Reading the dry-run summary

`summary` renders in this order (items 1–8): **action** (journey, network,
sender, targets, coin, amount in human and base units); **simulation**
status (the Move abort verbatim on failure); **balance changes** (sender
rows in human units with symbol; rows for other addresses are flagged
`⚠ other address`); **gas** (net gas, builder budget, the signed or
margined budget, the cap); **risk** (AlphaLend withdraw/borrow/repay: health
factor before → after, utilisation, headroom, available liquidity; a
projected HF under `--min-hf` is marked `BELOW THRESHOLD`);
**expected-vs-simulated** (stake/unstake, vault deposit/withdraw);
**side effects**; **next step** (`nextStep.execute` and `nextStep.emitTx`
are the exact re-invocation commands; in `--emit-tx` mode also the file
path and the `execute-signed-tx` recipe). `guardrails[]` lists every
evaluated guardrail with `passed`, `observed` and `limit`, so a refusal
shows every reason at once.

Side-effect codes and their texts:

| Code                       | Journeys                     | Text                                                                                                                              |
| -------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `POSITION_CAP_CREATED`     | W1 supply (cap-less sender)  | "No PositionCap found: this transaction creates one and transfers it to <sender>."                                                |
| `ADDRESS_BALANCE_PROCEEDS` | W2, W3, W5, W7, W9           | "Proceeds are credited to your address balance (`send_funds`), not as a new Coin object — check total balance, not coin objects." |
| `STSUI_MINT_FROM_REWARDS`  | W5 claim                     | "On mainnet, SUI rewards ≥ 3 MIST are minted to stSUI<, and re-supplied when --claim-and-deposit-all>."                           |
| `LP_SECOND_LEG`            | W6 deposit (LP)              | "The other LP leg (<amount> <SYMBOL>) is also spent from your wallet."                                                            |
| `NAVI_ORACLE_GAS`          | W6 deposit (Lending)         | "Lending (Navi) deposits perform an oracle update: gas is materially higher (observed ≈ 0.064 SUI)."                              |
| `ALPHAVAULT_TWO_STEP`      | W7 withdraw (AlphaVault)     | "AlphaVault withdrawals are two-step: this initiates a ticket claimable after <ETA>; run `withdraw.mjs claim` then."              |
| `FIRST_RECEIPT_ONLY`       | W7 withdraw (non-AlphaVault) | "The SDK acts on its first receipt in this pool; additional receipts, if any, are not visible to this script."                    |
| `SUI_FROM_GAS_COIN`        | W8 stake                     | "SUI is split from the gas coin: the sender needs amount + gas."                                                                  |
| `REPAY_REFUND`             | W4 repay                     | "Any over-payment is refunded to your address balance."                                                                           |

Journey ids: W1 supply, W2 withdraw, W3 borrow, W4 repay, W5 claim-rewards
(AlphaLend); W6 deposit, W7 withdraw (vaults); W8 stake, W9 unstake (stSUI).
