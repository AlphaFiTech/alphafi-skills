# SDK endpoint knobs at the pinned versions

The scripts are pinned to the published `@alphafi/alphalend-sdk 4.1.0`,
`@alphafi/alphafi-sdk 2.2.0` and `@alphafi/stsui-sdk 2.0.3` (plus one
`@mysten/sui 2.x`). The environment variables in `environment.md` are
forwarded into every constructor knob the pinned versions expose; the table
says which ones are honoured and which are **inert** until the next SDK
releases.

| Environment variable | `@alphafi/alphalend-sdk` 4.1.0                                                                                          | `@alphafi/alphafi-sdk` 2.2.0 (vaults)                            | `@alphafi/stsui-sdk` 2.0.3                                                                                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUI_NETWORK`        | honoured — `new AlphalendClient(network, …)`                                                                            | honoured — `new AlphaFiSDK({ network, … })`                      | honoured — `setConf("testing")` for testnet, `"production"` otherwise (the stSUI coin type does not follow it: testnet is best-effort)                                                                                        |
| `SUI_RPC_URL`        | **inert** — `grpcUrl`/`grpcToken` are passed but the published constructor has no such options (until 4.2.0)            | **inert** — same, until 2.3.0                                    | n/a — the SDK has no write client and no gRPC knob                                                                                                                                                                            |
| `SUI_GRAPHQL_URL`    | honoured — constructor argument 2 (`graphqlUrl`)                                                                        | honoured — `graphqlUrl` option                                   | honoured — `setGraphQLUrl(url)` of the SDK's internal `common/graphql.js` (2.0.3 does not re-export it from the package entry; the scripts import it by file URL — a missing function is a clear exit 4, never a `TypeError`) |
| `ALPHAFI_API_URL`    | n/a — the AlphaLend API URL `https://api.alphalend.xyz/public/graphql` is hard-coded and **not overridable** (G-A4)     | honoured — `apiBaseUrl` option (`/public/config`, `/public/apr`) | n/a — `api.alphafi.xyz` is used for USD TVL only, not by the v1 scripts                                                                                                                                                       |
| `SUI_RPC_TOKEN`      | **inert** — passed as `grpcToken`, ignored at 4.1.0                                                                     | **inert** — passed as `grpcToken`, ignored at 2.2.0              | n/a                                                                                                                                                                                                                           |
| —                    | `coinMetadataMap` option honoured (the only escape from `api.alphalend.xyz` for coin metadata; not used by the scripts) | —                                                                | —                                                                                                                                                                                                                             |

Consequences at the v1 pins:

- `SUI_RPC_URL` governs **only the script client** (build, simulate,
  execute, `getBalance`, the endpoint probe). The SDKs keep their own
  transports and default endpoints (`https://graphql.mainnet.sui.io/graphql`,
  `https://fullnode.mainnet.sui.io:443`) for reads; `SUI_GRAPHQL_URL` is the
  one override that reaches all three SDKs.
- The alphalend GraphQL API host (`api.alphalend.xyz`) and its Lazer
  price-update proxy are hard-coded in `@alphafi/alphalend-sdk` — no
  variable redirects them, and the nested `@alphafi/alphalend-sdk@3.1.1`
  inside `@alphafi/alphafi-sdk 2.2.0` behaves the same for decimals/prices.
- The scripts always pass `grpcUrl` inside the SDK options object anyway
  (unknown options are ignored by both constructors), so re-pinning to
  `4.2.0` / `2.3.0` activates it without a code change; the same re-pin
  removes the nested `alphalend-sdk@3.1.1` tree (two `@mysten/sui@1.45.2`
  copies, the deprecated `@mysten/sui.js`) and the `npm ls` invalid-peer
  warning. These are functional today but may be flagged by supply-chain
  scanners; the README's "Known dependency issues" section tracks them.

A proof that the honoured knobs really propagate: with
`SUI_GRAPHQL_URL=https://invalid.invalid` the three read scripts
`markets.mjs`, `pools.mjs` and `info.mjs` exit 4 `E_UPSTREAM` naming the
GraphQL host, and succeed with the variable unset.
