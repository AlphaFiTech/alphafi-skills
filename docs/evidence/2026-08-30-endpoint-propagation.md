# Live evidence — endpoint-override propagation and upstream-unreachable checks (SPEC-ASK-007 §D6 item 6; SPEC-ASK-002 Live 3 `graphql_override_live`; SPEC-ASK-004 Live 3; T66)

Read-only, no key, 2026-08-30 12:40–13:00 UTC. Every command was run from the repository root with `NODE_USE_ENV_PROXY=1`; exit codes and the error lines are quoted verbatim from the `--json` envelopes (`errors[0]`) and the `--quiet` human output.

## 1. `SUI_GRAPHQL_URL=https://invalid.invalid` vs unset (REQ-ASK-044 acceptance)

| Script                                  | `SUI_GRAPHQL_URL=https://invalid.invalid`                                                                                                                                                                                                                                                                                                                                   | Unset                               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `alphafi-alphalend/scripts/markets.mjs` | **exit 4** — `E_UPSTREAM: api.alphalend.xyz gave no usable answer for markets`; cause `E_UPSTREAM: api.alphalend.xyz gave no usable answer for getAllMarkets (the SDK returned undefined) \| Error getting markets: fetch failed`; `markets: unknown`                                                                                                                       | exit 0, `markets: ok` (34)          |
| `alphafi-vaults/scripts/pools.mjs`      | **exit 4** — `E_UPSTREAM: api.alphafi.xyz gave no usable answer for pools`; cause `fetch failed`; `pools: unknown`                                                                                                                                                                                                                                                          | exit 0, `pools: ok` (77)            |
| `alphafi-stsui/scripts/info.mjs`        | **exit 4** — `E_UPSTREAM: stsui-sdk returned "0" for exchangeRate, apyPct, aprPct, totalStakedSui, fees — Sui GraphQL invalid.invalid (https://invalid.invalid)`; cause `… exchangeRate: lstInfo failed fetch failed \| … apyPct: error fetch failed \| …`; progress line `… reading stSUI info from Sui GraphQL invalid.invalid (https://invalid.invalid) (window 7 days)` | exit 0, `stsui: ok` (rate 1.03714…) |

**Propagation is proven for all three SDKs** — with the override set, every read fails, and succeeds with it unset — but the host **named** differs by SDK:

- `info.mjs` names the GraphQL host (`Sui GraphQL invalid.invalid (https://invalid.invalid)`), as SPEC-ASK-002 Live 3 words it.
- `markets.mjs` and `pools.mjs` name the AlphaFi API host of the section (`api.alphalend.xyz`, `api.alphafi.xyz`), not `invalid.invalid`: the alphalend and vaults SDKs swallow the GraphQL failure inside their own market/pool initialisation and rethrow `fetch failed` / return `undefined`, so the runtime cannot attribute the failure to the override and names the section's declared dependency (SPEC-ASK-004 §D6 / SPEC-ASK-005 §D6 unknown-naming). Recorded as Q-IMPL-ASK-152 (wording of the live check vs observed naming); the `references/sdk-knobs.md` sentence describes what is actually printed.

## 2. Defects found by this check and fixed forward (commit `1593783`)

The first `info.mjs` run under the override failed with `E_UPSTREAM: unexpected failure — mod.setGraphQLUrl is not a function`: `@alphafi/stsui-sdk 2.0.3` does not re-export `setGraphQLUrl` from its package entry (it lives in `dist/esm/common/graphql.js`; the `exports` map admits only `"."`, so a deep import is refused too). The unit tests stub the SDK module and could not see this. Fix: `skills/alphafi-stsui/scripts/lib/sdk.mjs` resolves the package entry with `import.meta.resolve` and imports the sibling `common/graphql.js` by file URL (the same module instance the SDK's reads use), falling back to a clear error naming the SDK and `SUI_GRAPHQL_URL`. The same run showed the SDK's `console.log("error", err)` (`common/utils.js`) landing on **stdout ahead of the `--json` envelope**; reads now capture `console.log`/`console.warn` as well as `console.error` into the unknown cause. Tests: `test/unit/reads-stsui-override.test.mjs` ×4. The table above is the re-run after the fix.

## 3. `api.alphalend.xyz` unreachable (SPEC-ASK-004 Live 3)

Made unreachable in-process with a fetch-intercepting `--import` preload (no root, no sandbox change) that throws `TypeError: fetch failed` (cause `connect ECONNREFUSED api.alphalend.xyz:443`) for that host only:

```js
// deny-alphalend-api.mjs (scratch, not committed)
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : (input?.url ?? String(input));
  if (new URL(url).host === "api.alphalend.xyz")
    throw new TypeError("fetch failed", {
      cause: new Error("connect ECONNREFUSED api.alphalend.xyz:443 (T66 preload)"),
    });
  return realFetch(input, init);
};
```

| Command                                                                                                            | Exit  | `errors[0]`                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------ | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --import deny-alphalend-api.mjs skills/alphafi-alphalend/scripts/markets.mjs --json`                         | **4** | `E_UPSTREAM: api.alphalend.xyz gave no usable answer for markets` — cause `… getAllMarkets (the SDK returned undefined) \| Error getting markets: Failed to initialize market data: fetch failed. The SDK requires market data to function properly.` |
| `node --import deny-alphalend-api.mjs skills/alphafi-alphalend/scripts/positions.mjs --address 0x94e3…b474 --json` | **4** | `E_UPSTREAM: api.alphalend.xyz gave no usable answer for positions` (same cause); `positions: unknown` — never an empty list                                                                                                                          |

Both name `api.alphalend.xyz` and exit 4, as SPEC-ASK-004 Live 3 requires. The `ALPHAFI_API_URL=https://invalid.invalid` variant for `alphafi-vaults/scripts/positions.mjs` (exit 4, `vaultPositions: unknown`, `walletBalances: ok`) is recorded in `2026-08-30-w2-w5-dry-runs.md`.
