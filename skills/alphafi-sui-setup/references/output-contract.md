# Output contract — envelope and exit codes

Every script emits exactly one `Envelope` on stdout — pretty JSON with
`--json`, otherwise the human rendering of the same fields in the same
order. Nothing else is printed to stdout; progress lines (`… fetching …`,
`… simulating`) go to stderr and `--quiet` suppresses them. `--help` prints
usage instead of an envelope and exits 0 without any network call. Usage
and environment errors raised before flag parsing completes are still
emitted as a JSON envelope when `--json` is on the command line.

## Envelope

```ts
interface Envelope {
  schemaVersion: 1;
  skill: string;
  script: string;
  journey: string; // e.g. "W1"
  network: string;
  mode: "read" | "dry-run" | "emit-tx" | "execute";
  ok: boolean;
  exitCode: number;
  sender?: string;
  params?: Record<string, string>; // parsed inputs, human + base units
  sections?: Record<string, unknown>; // reads: named sections (D8)
  summary?: DryRunSummary; // writes: SPEC-ASK-003 §D5
  execution?: ExecutionReport;
  emit?: { path: string; gasBudget: string };
  warnings: string[];
  errors: { code: string; message: string; cause?: string }[];
}
interface ExecutionReport {
  digest: string;
  success: boolean;
  error?: string;
  gas: GasReport;
  balanceChanges: BalanceChange[];
  confirmation: ConfirmationRecord;
}
interface BalanceChange {
  address: string;
  coinType: string;
  symbol: string;
  decimals: number;
  amountBase: string;
  amountHuman: string;
  isSender: boolean;
}
interface SimulationResult {
  success: boolean;
  error?: string;
  gas: GasReport;
  balanceChanges: BalanceChange[];
}
```

Rendering rules: amounts always as `<human> <SYMBOL> (<base> base units)`;
addresses in full; the secret-redaction hook runs over the serialized
envelope and every thrown error before printing.

Notes on the fields:

- `sections` (reads) — one entry per named read, in a fixed order per
  script. Each carries a `status`: `{ status: "ok", items: [...] }` for
  arrays and Maps, `{ status: "ok", ...value }` for objects,
  `{ status: "empty", items: [] }` for a genuine empty result (or a zero
  balance), `{ status: "unknown", cause }` when the upstream gave no usable
  answer (`cause` names the host). Every section is attempted even after an
  unknown one; the first unknown records one `E_UPSTREAM` error (exit 4).
- `summary` (writes) — the `DryRunSummary` described in
  `execution-modes.md` §Reading the dry-run summary.
- `emit` — exactly `{ path, gasBudget }`; the recipe and the notes are in
  `summary.nextStep.recipe` and in the emitted file's `notes[]`.
- `execution` — the `ExecutionReport` above; after a successful execution
  of a journey whose proceeds land in the address balance (W2, W3, W5, W7,
  W9) it additionally carries
  `addressBalance: { coinType, symbol, decimals, totalBalanceBase, totalBalanceHuman, note: string[] }`
  (`address-balance.md`).
- `warnings` — `W_<NAME>: …` strings (failing `warn` guardrails,
  `W_KEY_IGNORED_IN_EMIT`, `W_COIN_META_UNKNOWN`, …).
- `errors` — every recorded error; the first one's class sets `exitCode`.

## Exit codes

| Code | Class                                                              | Examples (error `code`)                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | success (reads; simulation passed for writes; execution succeeded) | —                                                                                                                                                                                                                      |
| 2    | usage                                                              | `E_USAGE`, `E_KEY_SCHEME`, ambiguous symbol (`E_AMBIGUOUS_SYMBOL`), missing side flag on LP deposit                                                                                                                    |
| 3    | environment                                                        | `E_REPO_ROOT`, `E_DEPS_MISSING`, `E_RPC_NOT_GRPC`, `E_RPC_UNREACHABLE`                                                                                                                                                 |
| 4    | upstream unknown                                                   | `E_UPSTREAM`: SDK returned `undefined`, threw, or returned `"0"`/`"Infinity"` (stsui) — message names the dependency (`api.alphalend.xyz`, `api.alphafi.xyz`, GraphQL, Lazer, Hermes) and carries the underlying cause |
| 5    | guardrail refusal                                                  | `E_GUARD_<NAME>` per SPEC-ASK-003 §D1                                                                                                                                                                                  |
| 6    | simulation failed                                                  | `E_SIM_FAILED` with the Move abort/error verbatim                                                                                                                                                                      |
| 7    | confirmation required                                              | `E_CONFIRM_REQUIRED` (no TTY, no `--yes`)                                                                                                                                                                              |
| 8    | on-chain execution failed                                          | `E_EXEC_FAILED` with digest and effects error                                                                                                                                                                          |

Unknown vs empty: a read that yields `undefined` (alphalend), throws
(alphafi-sdk) or returns the stsui `"0"`/`"Infinity"` sentinel is
**unknown** → exit 4 and `sections.<name> = { status: "unknown", cause }`;
an empty array/map or a missing balance row is **empty** → exit 0 with
`{ status: "empty", items: [] }` or a zero balance. The alphalend SDK's
`console.error` noise is captured to stderr and quoted as `cause`. An
agent must report an unknown section as unknown — never as zero.

Exit code 0 on a write means the simulation passed every guardrail
(`--dry-run`), the bytes were written (`--emit-tx`) or the transaction
executed successfully on chain (`--execute`).
