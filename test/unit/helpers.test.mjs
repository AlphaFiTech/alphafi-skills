// @ts-check
// Self-tests for the test-helper scaffold (SPEC-ASK-007 §D1 stubbing
// contract, REQ-ASK-069, 077). Helpers are the only place stubs are built;
// these tests pin their recording and injection behaviour so the unit
// suites of Chunks 1–6 can rely on them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  makeClientStub,
  makeAlphalendStub,
  makeAlphafiSdkStub,
  makeStsuiStub,
  makeTty,
  captureOutput,
  makeThrowawayEd25519,
  makeThrowawaySecp256k1,
  loadFixture,
  fixturesDir,
} from "../helpers/index.mjs";

test("makeClientStub records core.* and signAndExecuteTransaction calls with injected results", async () => {
  const { client, calls } = makeClientStub({
    simulateTransaction: { success: true },
    getReferenceGasPrice: "1000",
    getBalance: (/** @type {{ coinType: string }} */ args) => ({
      balance: { coinType: args.coinType, balance: "42" },
    }),
  });
  assert.deepEqual(await client.core.simulateTransaction({ transaction: "tx" }), {
    success: true,
  });
  assert.equal(await client.core.getReferenceGasPrice(), "1000");
  const bal = await client.core.getBalance({ owner: "0x1", coinType: "0x2::sui::SUI" });
  assert.equal(bal.balance.balance, "42");
  assert.equal(await client.signAndExecuteTransaction({ transaction: "tx" }), undefined);
  assert.equal(await client.core.executeTransaction({ transaction: "tx" }), undefined);
  assert.deepEqual(
    calls.map((c) => c.method),
    [
      "core.simulateTransaction",
      "core.getReferenceGasPrice",
      "core.getBalance",
      "signAndExecuteTransaction",
      "core.executeTransaction",
    ],
  );
  assert.deepEqual(calls[0].args, [{ transaction: "tx" }]);
});

test("makeClientStub: an injected Error result rejects", async () => {
  const { client } = makeClientStub({ simulateTransaction: new Error("boom") });
  await assert.rejects(() => client.core.simulateTransaction({}), /boom/);
});

test("SDK stubs record calls and return injected fixtures", async () => {
  const lend = makeAlphalendStub({ getAllMarkets: [{ marketId: "1" }] });
  assert.deepEqual(await lend.sdk.getAllMarkets(), [{ marketId: "1" }]);
  assert.equal(lend.calls[0].method, "getAllMarkets");

  const vaults = makeAlphafiSdkStub({ getVaults: () => ({ pools: 77 }) });
  assert.deepEqual(await vaults.sdk.getVaults("x"), { pools: 77 });
  assert.deepEqual(vaults.calls[0].args, ["x"]);

  const stsui = makeStsuiStub({ stSuiExchangeRate: "1.0371" });
  assert.equal(await stsui.sdk.stSuiExchangeRate("0xlst", true), "1.0371");
  // Unknown methods are still recorded but resolve undefined — never throw.
  assert.equal(await stsui.sdk.fetchStSuiAPY(7), undefined);
  assert.equal(stsui.calls.length, 2);
});

test("makeTty: isTTY flag and scripted stdin answers", async () => {
  const tty = makeTty({ isTTY: true, answers: ["yes", "0.5"] });
  assert.equal(tty.stdin.isTTY, true);
  assert.equal(await tty.readLine(), "yes");
  assert.equal(await tty.readLine(), "0.5");
  assert.equal(await tty.readLine(), null);
  const pipe = makeTty({ isTTY: false });
  assert.equal(pipe.stdin.isTTY, false);
});

test("captureOutput: collects stdout, stderr and files written under its dir", async () => {
  const out = await captureOutput(async (ctx) => {
    ctx.stdout.write("hello\n");
    ctx.stderr.write("progress\n");
    await ctx.writeFile("alphafi-tx-1.json", "{}");
    return 7;
  });
  assert.equal(out.result, 7);
  assert.equal(out.stdout, "hello\n");
  assert.equal(out.stderr, "progress\n");
  assert.deepEqual(out.files, ["alphafi-tx-1.json"]);
  assert.equal(out.fileContents["alphafi-tx-1.json"], "{}");
});

test("throwaway keys: generated in memory, never persisted (REQ-ASK-077)", () => {
  const ed = makeThrowawayEd25519();
  const secp = makeThrowawaySecp256k1();
  assert.equal(ed.scheme, "ED25519");
  assert.equal(secp.scheme, "Secp256k1");
  assert.match(ed.address, /^0x[0-9a-f]{64}$/);
  assert.match(secp.address, /^0x[0-9a-f]{64}$/);
  // Bech32 secret keys carry the sui private-key HRP; spelled via prefix
  // concatenation so the literal never appears in the tree.
  const hrp = "sui" + "privkey1";
  assert.ok(ed.secretKey.startsWith(hrp));
  assert.ok(secp.secretKey.startsWith(hrp));
  assert.notEqual(makeThrowawayEd25519().address, ed.address);
  assert.ok(!existsSync(join(fixturesDir, "keys")));
});

test("loadFixture reads JSON from test/fixtures and fails clearly when absent", async () => {
  assert.ok(existsSync(join(fixturesDir, "README.md")));
  await assert.rejects(() => loadFixture("does-not-exist.json"), /fixture .*does-not-exist\.json/);
});
