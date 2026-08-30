# Address-balance proceeds

Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.

## Which journeys

Every AlphaFi write that pays the sender out uses `send_funds`:

| Journey           | Skill               | Proceeds coin                                                          |
| ----------------- | ------------------- | ---------------------------------------------------------------------- |
| W2 withdraw       | `alphafi-alphalend` | the withdrawn market coin                                              |
| W3 borrow         | `alphafi-alphalend` | the borrowed market coin                                               |
| W5 claim-rewards  | `alphafi-alphalend` | the reward coins (SUI rewards ≥ 3 MIST are minted to stSUI on mainnet) |
| W7 vault withdraw | `alphafi-vaults`    | the pool's withdrawn coin(s)                                           |
| W9 unstake        | `alphafi-stsui`     | SUI                                                                    |

W4 repay refunds any over-payment the same way.

## What to check

Address balances are not objects: listing the sender's `Coin` objects after
one of these transactions can show **no new coin** and a total that looks
unchanged, even though the transfer succeeded. Check the total instead:

- gRPC: `client.core.getBalance({ owner: <address>, coinType: <coin type> })`
  → `balance.balance` (base units) — this is what the scripts use.
- The scripts' own reads (`balances.mjs`, `positions.mjs`) report totals,
  not coin objects.

## What the scripts print

The dry-run summary of W2/W3/W5/W7/W9 lists the side effect
`ADDRESS_BALANCE_PROCEEDS`: "Proceeds are credited to your address balance
(`send_funds`), not as a new Coin object — check total balance, not coin
objects." After a successful `--execute` the same scripts read the sender's
post-transaction total for the proceeds coin via `getBalance` and print the
sentence at the top of this file followed by
`Total <SYMBOL> balance now: <human> <SYMBOL> (<base> base units)`; in
`--json` the two lines are `execution.addressBalance.note[]` next to
`totalBalanceBase` / `totalBalanceHuman`.
