# Environment contract

Every script — the seven reads, the nine writes and `scripts/check-env.mjs`
— resolves the same environment before doing anything else, from the
process environment only (never from a config file, never from a flag that
carries key material). `SUI_RPC_URL` is a **gRPC** endpoint: JSON-RPC URLs
no longer work on public Sui fullnodes (every JSON-RPC method answers
`-32601 … deprecated`), so a JSON-RPC URL makes a script exit 3
`E_RPC_NOT_GRPC` at its first network call.

## `RuntimeEnv`

What the scripts derive from the variables (the key itself is never part
of it — only its presence):

```ts
interface RuntimeEnv {
  network: "mainnet" | "testnet"; // SUI_NETWORK, default "mainnet"
  rpcUrl: string; // SUI_RPC_URL — gRPC endpoint
  graphqlUrl?: string; // SUI_GRAPHQL_URL (optional override)
  alphafiApiUrl?: string; // ALPHAFI_API_URL (optional; AlphaFiSDK.apiBaseUrl only)
  address?: string; // --address > SUI_ADDRESS
  hasKey: boolean; // SUI_PRIVATE_KEY present (value never stored here)
}
```

## Variables

| Variable          | Semantics                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUI_NETWORK`     | `mainnet` (default) or `testnet`. Any other value → exit 2 `E_USAGE`. `testnet` maps to `"testnet"` for `AlphalendClient`/`AlphaFiSDK` and `setConf("testing")` for stsui-sdk; documented as unverified/best-effort (REQ-ASK-050).                                                                                                                   |
| `SUI_RPC_URL`     | **gRPC** endpoint. Default when `SUI_NETWORK=mainnet`: `https://fullnode.mainnet.sui.io:443`. **No default for testnet** — absence with `SUI_NETWORK=testnet` → exit 2 `E_USAGE: SUI_RPC_URL is required when SUI_NETWORK=testnet`, before any network call. The setup skill and README state that JSON-RPC URLs no longer work on public fullnodes. |
| `SUI_GRAPHQL_URL` | Optional. Propagated to `AlphalendClient(network, graphqlUrl)`, `AlphaFiSDK({graphqlUrl})`, stsui `setGraphQLUrl()` (REQ-ASK-044). Not used by the script client.                                                                                                                                                                                    |
| `ALPHAFI_API_URL` | Optional. Propagated to `AlphaFiSDK({apiBaseUrl})` only — the alphalend GraphQL URL is hard-coded in the SDK (G-A4) and `references/sdk-knobs.md` says so.                                                                                                                                                                                           |
| `SUI_ADDRESS`     | Sender when `--address` is absent. In `--execute` mode the key-derived address wins and any explicit address must equal it (SPEC-ASK-003 §D3).                                                                                                                                                                                                       |
| `SUI_PRIVATE_KEY` | bech32 `suiprivkey…`; read only inside `keys.mjs` in `--execute` mode; never copied into `RuntimeEnv` (SPEC-ASK-003 §D2).                                                                                                                                                                                                                            |
| `SUI_RPC_TOKEN`   | Passed through to the SDK constructors as `grpcToken` (the HEAD-derived SDKs' knob); accepted but inert at the v1 pins, never printed (REQ-ASK-044; SDK-release dependency per SPEC-ASK-007 §D3).                                                                                                                                                    |

`grpcUrl` propagation: at the v1 pins (`@alphafi/alphalend-sdk 4.1.0`,
`@alphafi/alphafi-sdk 2.2.0`) the knob does not exist, so `SUI_RPC_URL`
governs only the script client; the code passes `grpcUrl` inside the SDK
options object anyway (unknown options are ignored by both constructors),
so the re-pin to 4.2.0 / 2.3.0 activates it without a code change. Which
knobs each pinned version honours is tabulated in `sdk-knobs.md`.

## Sender resolution

`--address` > `SUI_ADDRESS`. In `--execute` mode the address derived from
the key is used when neither is given, and an explicit address must equal
it (`E_GUARD_SIGNER_MISMATCH` otherwise). Dry-run and emit-tx require an
address and **do not require a key**: a key that happens to be set is
never read in `--dry-run` and is ignored with `W_KEY_IGNORED_IN_EMIT` in
`--emit-tx`. Read scripts take `--address` (or `SUI_ADDRESS`) and never a
key.

## Validation order

(The script-side client the steps below probe and build with is one
`SuiGrpcClient({ network, baseUrl: SUI_RPC_URL })` from `@mysten/sui/grpc`;
see `execution-modes.md` §The write sequence.)

1. `SUI_NETWORK` invalid → exit 2 before anything else.
2. `SUI_NETWORK=testnet` without `SUI_RPC_URL` → exit 2 naming the variable,
   before any client is constructed.
3. The gRPC client is constructed once per process, lazily, and probed with
   `core.getReferenceGasPrice()` on first use (`check-env.mjs` probes
   eagerly). A JSON-RPC/HTTP answer → exit 3 `E_RPC_NOT_GRPC`; DNS,
   connection or timeout failure → exit 3 `E_RPC_UNREACHABLE`.

## Dependencies

The scripts run only with the repository's root `node_modules`: after
cloning, or after installing the Claude Code plugin (Claude Code does not
run `npm install` for a plugin), run `npm install` (or `npm ci`) once in the
repository root. Until then every script exits 3 with
`E_DEPS_MISSING: dependencies not installed; run "npm install" (or "npm ci") in <repository root>`.
Scripts locate that root from their own file location (through symlinked
skill directories and the plugin cache alike), so the working directory
never matters; a script outside any clone exits 3 `E_REPO_ROOT`.

## Checking the environment

`node skills/alphafi-sui-setup/scripts/check-env.mjs [--json]` prints the
resolved `network` and `rpcUrl`, the `referenceGasPrice` from a live probe,
`suiAddressSet` / `suiPrivateKeySet` (presence only — values are never
printed), `nodeVersion`, any `graphqlUrl` / `alphafiApiUrl` override, and
the per-skill host list. Its exit code is the probe's: 0, or 3 with the
mapped error.

The per-skill host list it prints (the normative list of each skill's
`compatibility` field; only the gRPC fullnode is probed):

| Skill               | Hosts                                                                                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alphafi-sui-setup` | Sui mainnet gRPC fullnode (`fullnode.mainnet.sui.io:443`)                                                                                                                                                                                      |
| `alphafi-alphalend` | gRPC fullnode, Sui GraphQL (`graphql.mainnet.sui.io`), `api.alphalend.xyz` (reads + Lazer price updates for withdraw/borrow), `api.alphafi.xyz`, `ws.stsui.com` (best-effort stSUI staking APR on `markets.mjs`; unreachable ⇒ `stakingApr` 0) |
| `alphafi-vaults`    | gRPC fullnode, Sui GraphQL, `api.alphalend.xyz`, `api.alphafi.xyz`, `hermes.pyth.network` (only for `Lending`/Navi deposits)                                                                                                                   |
| `alphafi-stsui`     | gRPC fullnode, Sui GraphQL, `api.alphafi.xyz` (USD TVL only)                                                                                                                                                                                   |
