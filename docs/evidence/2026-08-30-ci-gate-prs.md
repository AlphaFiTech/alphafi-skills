# Live evidence — CI gates via synthetic pull requests (SPEC-ASK-007 §D4, V007-2; SPEC-ASK-001 V001-13; REQ-ASK-071, 076, 077; T58)

Recorded 2026-08-30 from the plan's T58 table (metarepo
`docs/ws/alphafi-skills/plan.md`, Chunk 8 implement notes (f)); copied into
the deliverable repo so the run ids travel with the release (review m8).
Four `chore/ci-gate-*` branches, one PR each, each expected **red** on
exactly the job its change targets. All four PRs were closed without merge
and their branches deleted; the remote holds `main` only and the synthetic
key-prefix string is in no reachable history.

| PR  | Branch                      | Intended gate                                             | Red job(s)                                                       | Green jobs                                    | Run (pull_request event)                                                 |
| --- | --------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| #1  | `chore/ci-gate-frontmatter` | Claude-only frontmatter field (`allowed-tools`) ⇒ job 4   | `skills` (+ `unit`: `docs-contract` mirrors the check by design) | install, lint, plugin, versions, secrets      | <https://github.com/AlphaFiTech/alphafi-skills/actions/runs/33311323696> |
| #2  | `chore/ci-gate-skill-size`  | 503-line `SKILL.md` ⇒ job 4                               | `skills` (+ `unit`, same mirror)                                 | install, lint, plugin, versions, secrets      | <https://github.com/AlphaFiTech/alphafi-skills/actions/runs/33311325178> |
| #3  | `chore/ci-gate-versions`    | `skills/` change without version bump / CHANGELOG ⇒ job 6 | `versions` only                                                  | install, lint, unit, skills, plugin, secrets  | <https://github.com/AlphaFiTech/alphafi-skills/actions/runs/33311326884> |
| #4  | `chore/ci-gate-secrets`     | committed synthetic bech32 key prefix + 50×`q` ⇒ job 7    | `secrets` only                                                   | install, lint, unit, skills, plugin, versions | <https://github.com/AlphaFiTech/alphafi-skills/actions/runs/33311134666> |

Notes:

- PRs #1/#2 also bumped the five version fields + `CHANGELOG.md` so job 6
  was not a second violation.
- #3: the push-event run of the same head is all green — the bump gate is
  PR-only by design (`version-gate.mjs` without `--base` asserts the lockstep
  only).
- #4: the synthetic string sat in a `.lock` file (the `docs-contract`
  whole-tree walk skips `.lock`, gitleaks does not) and was committed with
  `SKIP=gitleaks` on that branch only (Q-IMPL-ASK-142). The string is a
  bech32 prefix followed by fifty `q`s — not a key.
- The gitleaks rules live in `.gitleaks.toml` (loaded by the pre-commit hook
  via `--config` and by CI job 7), not inline in `.pre-commit-config.yaml`
  (Q-IMPL-ASK-178).
