// @ts-check
// Probe for root-locate.test.mjs: imports the shared root module exactly as
// a domain script does (first statement) and prints what it resolved. Not a
// test file itself (no `.test.mjs` suffix).
import { REPO_ROOT, depsPresent } from "../../skills/alphafi-sui-setup/scripts/lib/root.mjs";

process.stdout.write(JSON.stringify({ repoRoot: REPO_ROOT, depsPresent: depsPresent() }));
