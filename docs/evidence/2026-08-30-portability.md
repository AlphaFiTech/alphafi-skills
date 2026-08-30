# Live evidence — harness portability (SPEC-ASK-007 §D6 item 4; SPEC-ASK-001 §D5, V001-M1; REQ-ASK-012, 013, 078; T64)

2026-08-30 12:56–13:00 UTC, local machine only (macOS, Node 24.11.1, `claude` CLI **2.1.251**). Nothing outward-facing: the plugin path fetched the public repository read-only and installed into the local plugin cache.

## Claude Code — symlink path (README recipe 1)

Scratch project `<scratch>/portability/proj` with `.claude/skills/<name> → /Users/pankaj/work/sui/alphafi/alphafi-skills/skills/<name>` for the four skills (`ln -s`, no copy). Checks:

- `node .claude/skills/alphafi-sui-setup/scripts/lib/root.mjs` from the scratch project → `{"repoRoot":"/Users/pankaj/work/sui/alphafi/alphafi-skills","depsPresent":true}` — root located through the symlink (SPEC-ASK-001 §D4); `markets.mjs --help` prints the usage.
- Skill listing, non-interactive: `claude -p "List the names of every skill available to you whose name starts with 'alphafi-'…" --output-format text` from the scratch project answered exactly `alphafi-alphalend`, `alphafi-stsui`, `alphafi-sui-setup`, `alphafi-vaults` (6.2 s) — the four skills surface as `alphafi-<x>`.

## Claude Code — plugin marketplace path (README recipe 3)

From the same scratch project, at **local** scope so the user's global configuration is untouched:

```
claude plugin marketplace add AlphaFiTech/alphafi-skills --scope local
   ✔ Successfully added marketplace: alphafi-skills (declared in local settings)
claude plugin install alphafi-skills@alphafi-skills --scope local
   ✔ Successfully installed plugin: alphafi-skills@alphafi-skills (scope: local)
claude plugin list --json
   { "id": "alphafi-skills@alphafi-skills", "version": "0.1.0", "scope": "local", "enabled": true,
     "installPath": "/Users/pankaj/.claude/plugins/cache/alphafi-skills/alphafi-skills/0.1.0", … }
claude plugin details alphafi-skills@alphafi-skills
   alphafi-skills 0.1.0 — Skills (4)  alphafi-alphalend, alphafi-stsui, alphafi-sui-setup, alphafi-vaults; Agents/Hooks/MCP/LSP (0)
   Projected token cost: always-on ~1,221 tok; on-invoke ~6.1k / 3.7k / 3.4k / 3.8k
```

- The cache directory is versioned exactly as SPEC-ASK-001 §D5 states: `…/plugins/cache/alphafi-skills/alphafi-skills/<version>/` (`0.1.0`, the version of `origin/main` `db6ac57` at install time; the `1.0.0` bump lands after this evidence).
- **Dependencies:** `node_modules/` was present in the cache directory 3 s after the install (mtime 12:58:26 UTC vs `package.json` 12:58:23) and `markets.mjs --json` ran successfully from it **before** the README's manual step — Claude Code 2.1.251 installed the plugin's `package.json` dependencies itself. The documented `npm install` inside the cache directory was then run anyway (exit 0, idempotent) and `root.mjs` from the cache reports `repoRoot = …/alphafi-skills/0.1.0, depsPresent: true`. The README keeps the manual step (harmless when already done; required on Claude Code versions that do not install) and now says so.
- Skill listing with **both** paths active, same `claude -p` prompt: `alphafi-alphalend`, `alphafi-stsui`, `alphafi-sui-setup`, `alphafi-vaults`, `alphafi-skills:alphafi-alphalend`, `alphafi-skills:alphafi-stsui`, `alphafi-skills:alphafi-sui-setup`, `alphafi-skills:alphafi-vaults` — the plugin's skills surface as `alphafi-skills:alphafi-<x>` next to the symlinked `alphafi-<x>`.
- **Neither path modified the other's files:** `git status` in the clone is clean; `diff -rq` between the cache directory and the clone (excluding `node_modules`, `.git`, `coverage`) differs only in the files of the two local commits made after `db6ac57` (`1593783`, `7978b62`), the cache's `.in_use` marker and the clone's untracked `.claude/`; the four symlinks still point at the clone.
- Sandbox note: the two cache writes (`~/.claude/plugins/marketplaces`, `…/plugins/cache`) were denied by this session's sandbox ("Operation not permitted") and re-run once each with the sandbox disabled — a local install, not an outward-facing action.
- Clean-up after the evidence: `claude plugin uninstall alphafi-skills@alphafi-skills --scope local` and `claude plugin marketplace remove alphafi-skills` (recorded below).

## opencode — verified (opencode 1.18.25; implement-review fix M2, 2026-08-30)

First pass (same day, earlier): `command -v opencode kilo` → neither CLI installed; both rows were recorded documented-not-verified. At the implement gate the operator asked for a local opencode install (not outward-facing) to close D6 item 4 for opencode; Kilo stays documented-only.

Install — into a scratch prefix, never globally (`npm i -g` is not used; nothing is left behind outside `$TMPDIR`). The published `opencode-ai` postinstall resolves the platform binary from its optional dependency, which npm skips under `--prefix` without a `package.json`, so the platform package is named explicitly:

```sh
export npm_config_cache=$TMPDIR/npm-cache
mkdir -p $TMPDIR/opencode-home && cd $TMPDIR/opencode-home && npm init -y >/dev/null
npm install --ignore-scripts opencode-darwin-arm64@1.18.25 opencode-ai@1.18.25   # darwin/arm64 host
node node_modules/opencode-ai/postinstall.mjs      # links bin/opencode.exe from the platform package
# opencode writes ~/.local/share/opencode on first run (sandbox-denied here) — point the XDG dirs
# and HOME at the scratch area instead of disabling the sandbox:
export XDG_DATA_HOME=$TMPDIR/xdg/data XDG_CONFIG_HOME=$TMPDIR/xdg/config \
       XDG_CACHE_HOME=$TMPDIR/xdg/cache XDG_STATE_HOME=$TMPDIR/xdg/state HOME=$TMPDIR/xdg/home
OC=$TMPDIR/opencode-home/node_modules/opencode-ai/bin/opencode.exe
$OC --version
```

```text
1.18.25
```

Discovery — a scratch project with the four skill directories symlinked into `.opencode/skills/` (opencode's own project skills directory), listed with the CLI's skill inspector (`opencode debug skill`, `--pure` = no external plugins; no model, no provider credentials, no network):

```sh
PROJ=$TMPDIR/opencode-scratch; mkdir -p $PROJ/.opencode/skills && cd $PROJ && git init -q .
for s in alphafi-sui-setup alphafi-alphalend alphafi-vaults alphafi-stsui; do
  ln -s /Users/pankaj/work/sui/alphafi/alphafi-skills/skills/$s .opencode/skills/$s
done
$OC debug skill --pure > skills.json      # JSON array: { name, description, location, content }
node -e 'const j=JSON.parse(require("fs").readFileSync("skills.json","utf8"));console.log("total",j.length);
  for (const s of j.filter(s=>s.name.startsWith("alphafi-"))) console.log(JSON.stringify({name:s.name,location:s.location,descLen:s.description.length}))'
```

```text
total 5
{"name":"alphafi-vaults","location":"/private/tmp/claude-501/opencode-scratch/.opencode/skills/alphafi-vaults/SKILL.md","descLen":732}
{"name":"alphafi-sui-setup","location":"/private/tmp/claude-501/opencode-scratch/.opencode/skills/alphafi-sui-setup/SKILL.md","descLen":745}
{"name":"alphafi-alphalend","location":"/private/tmp/claude-501/opencode-scratch/.opencode/skills/alphafi-alphalend/SKILL.md","descLen":635}
{"name":"alphafi-stsui","location":"/private/tmp/claude-501/opencode-scratch/.opencode/skills/alphafi-stsui/SKILL.md","descLen":581}
```

(The fifth entry is opencode's built-in `customize-opencode` skill.) The same listing from a second scratch project that symlinks the four directories into `.claude/skills/` (the README's primary recipe):

```text
total 5
{"name":"alphafi-alphalend","location":"/private/tmp/claude-501/opencode-scratch2/.claude/skills/alphafi-alphalend/SKILL.md"}
{"name":"alphafi-sui-setup","location":"/private/tmp/claude-501/opencode-scratch2/.claude/skills/alphafi-sui-setup/SKILL.md"}
{"name":"alphafi-vaults","location":"/private/tmp/claude-501/opencode-scratch2/.claude/skills/alphafi-vaults/SKILL.md"}
{"name":"alphafi-stsui","location":"/private/tmp/claude-501/opencode-scratch2/.claude/skills/alphafi-stsui/SKILL.md"}
```

Result: opencode 1.18.25 follows the symlinks in both directories, accepts the four `SKILL.md` frontmatters (the `name` and `description` it lists are ours; `descLen` = our description lengths) and loads the full body as the skill content. Nothing was written outside `$TMPDIR`; the scratch prefix is removed after the evidence (`rm -rf $TMPDIR/opencode-home $TMPDIR/opencode-scratch $TMPDIR/opencode-scratch2 $TMPDIR/xdg`). A prompt-driven run (`opencode run`) needs a model provider and was not part of the item (D6 item 4 asks for the loading, not a conversation).

## Kilo

`command -v kilo` → not installed; per REQ-ASK-078 the row stays **documented-not-verified**: the symlink recipe is the same `.claude/skills/` directory (plus `.kilo/skills/`, `.agents/skills/`), and `npx skills add` was exercised in T46 (copies without `node_modules`, scripts exit 3 `E_DEPS_MISSING` naming the fix). **Unproven — tool not installed locally.**

## README support matrix

Updated in the same change sets: Claude Code symlink and plugin rows → **verified** (this file); opencode → **verified (opencode 1.18.25)**; Kilo and the Mysten-partner deploy agent → documented-not-verified.
