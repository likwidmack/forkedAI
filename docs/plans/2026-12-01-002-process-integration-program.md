# Process and integration program

Source: the doc "likwid-gaic: Process and Integration Simplification"
(2026-12-01) and the 2026-12-01 review. Phase 1 is already planned task by task
in [2026-12-01-review-followups.md](../superpowers/plans/2026-12-01-review-followups.md).

**Status:** approved 2026-12-01 (D1 check, D3 Dependabot, start Phase 1). D2, D4 and D5 run on their stated defaults.

## Phases

### Phase 1: Close the review

Verified when: `npm test` and `npm run stack:config` pass on
`fix/review-gateway-guards`, and the PR into `development` is merged.
Files to touch: as listed per task in the follow-up plan, plus
`docs/diagrams/`.

#### Step 1.1: Run the 8-task follow-up plan (Size: M, already sliced)

- Acceptance criteria: each task's own checks pass; the whole-branch review is clean.
- Verification command: `npm test`
- Files likely touched: see the follow-up plan.
- Test seams: `validate.mjs`; the `*-policy.test.mjs` suites; offline Caddy probe.
- Blocked by: none

#### Step 1.2: Land the architecture diagram (Size: XS)

- Acceptance criteria: `docs/diagrams/architecture.archgram.yaml` and `.svg` are committed; `archgram check` passes; the README links the SVG with alt text.
- Verification command: `npx --yes --loglevel=error archgram@0.10.1 check docs/diagrams/architecture.archgram.yaml`
- Files likely touched: `docs/diagrams/*`, `README.md`
- Test seams: `archgram check` (every node and edge source found).
- Blocked by: none

#### Step 1.3: Correct the write-access claim outside the repo (Size: XS)

- Acceptance criteria: the Claude doc and the scratch HTML diagram say engines may write `inbox/` and Ollama writes its own store.
- Verification command: read back the doc section and the HTML card text.
- Files likely touched: none in the repo.
- Test seams: none (prose).
- Blocked by: none

### Phase 2: One source per value, enforced

Verified when: `npm test` fails on a deliberately drifted copy (probe), and passes
on the branch.
Files to touch: `scripts/validate.mjs`, `scripts/drift-policy.mjs` (new),
`scripts/drift-policy.test.mjs` (new), `package.json`, the docs that copy values.

#### Step 2.1: Image-tag drift check (Size: S)

- Acceptance criteria: each image's tag in `.env.example`, Dockerfile `ARG` defaults and the CPU tag in `scripts/docker.mjs` must equal its `compose.yaml` / `compose.cpu.yaml` default; the error names the file, the image and both tags.
- Verification command: `npm test`; probe: change one copy locally, see the named failure, revert.
- Files likely touched: `scripts/drift-policy.mjs`, `scripts/drift-policy.test.mjs`, `scripts/validate.mjs`, `package.json`
- Test seams: `drift-policy.test.mjs` on in-memory text (pure helper).
- Blocked by: 1.1

#### Step 2.2: Port and storage-path drift check (Size: S)

- Acceptance criteria: any gateway port or storage-root path written in `README.md`, `docs/*.md` or `.agents/skills/**` must exist in `config/stack.json` / `config/storage.json`; the error names the file and line.
- Verification command: `npm test`; probe as in 2.1.
- Files likely touched: `scripts/drift-policy.mjs`, its test, `scripts/validate.mjs`
- Test seams: `drift-policy.test.mjs`.
- Blocked by: 2.1

#### Step 2.3: Replace remaining copies with links (Size: S)

- Acceptance criteria: values that 2.2 flags, or that repeat a config table, become links to the config file; 2.2 passes.
- Verification command: `npm test`
- Files likely touched: docs listed by 2.2's first run.
- Test seams: the 2.2 check itself.
- Blocked by: 2.2

### Phase 3: Automated image bumps

Verified when: the update bot's first run opens one grouped PR whose diff passes
the Phase 2 drift check unchanged.
Files to touch: `.github/dependabot.yml` (or `renovate.json`, per decision D3).

#### Step 3.1: Probe the bot on this repo's image syntax (Size: XS)

- Acceptance criteria: a written result of whether the chosen bot detects `${VAR:-image:tag}` defaults in `compose.yaml` and `ARG IMAGE=` defaults in Dockerfiles.
- Verification command: the bot's own dry-run or a scratch-branch run; result recorded in this plan.
- Files likely touched: none in the repo, or a scratch branch.
- Test seams: the bot's output.
- Blocked by: 2.1

#### Step 3.2: Configure grouped monthly image updates (Size: XS)

- Acceptance criteria: one config change; image updates grouped into one PR a month; the Phase 2 check guards copies.
- Verification command: `npm test`; first bot PR observed.
- Files likely touched: `.github/dependabot.yml`
- Test seams: Phase 2 drift check on the bot's PR.
- Blocked by: 3.1

### Phase 4: Model router (only if its gate is met)

Gate: a client needs model names that stay the same when profiles switch.
Fog until then; it gets its own plan at pickup. Nothing is built for it now.

### Phase 2 execution record

- 2.1 and 2.2 shipped as one module, `scripts/drift-policy.mjs`, wired into `scripts/validate.mjs`. Image versions compare by repository and version (the tag up to its first `-`), so upstream variant tags named in docs stay valid.
- Storage-path families are a root's parent folder only when that parent sits below a drive, `/mnt/x` or `~`; otherwise the root itself, so `E:\VIMG` does not claim all of `E:\`.
- 2.3: the check passed on its first run; no copies needed replacing.
- Probe: drifted `.env.example`, a stale doc tag, an unknown gateway port, a bad storage path and a one-source Compose bump each failed `npm test` with file and line.
- Independent review then found that the CPU LocalAI tag (`scripts/docker.mjs`, the commented `.env.example` line) and the GPU/CPU version pair were never compared exactly, so a LocalAI bump in one source passed. Fixed with exact checks against `compose.cpu.yaml` and a GPU/CPU version check; re-probed. Also fixed: source refs the extractor captures but cannot parse now fail instead of switching the check off (lines no pattern captures are still skipped); a tag at a sentence end; quoted or commented `.env.example` values; `docker.io/` prefixes; `https://LOCALHOST` and `[::1]`; `.agents/skills/**` and `scripts/host-ollama/` are now scanned.
- Documented limits: versions are pooled per repository; storage families follow the current config.

### Phase 3 execution record

- Re-derived 3.1 (2026-12-01, user approved): Dependabot reads `.github/dependabot.yml` from the default branch (`development`) only, so no bot run is possible before merge. The probe becomes the first real run after merge; Phase 2's drift check fails any partial bump on the bot's own PR.
- 3.2: `docker` (directory `/docker`) and `docker-compose` (directory `/`) added, monthly, each grouped into one PR; `validate.mjs` keeps both entries.
- Open, to record after the first run: does Dependabot detect the `*.Dockerfile` suffix names, `ARG *_IMAGE` defaults, and `${VAR:-image}` defaults in `compose.yaml` / `compose.cpu.yaml`? GitHub's docs are silent on all three.

## Decision log

| Decision                    | Chosen option                                                           | Why                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| D1 Generate or check copies | Check (approved)                                                        | Generating `compose.yaml` or `.env.example` rewrites hand comments and your local edits; a check stops drift with no new build step |
| D2 Image source of truth    | `compose.yaml`, `compose.cpu.yaml`, Dockerfile `ARG` defaults (default) | They are what actually runs; every other copy is checked against them                                                               |
| D3 Update bot               | Extend the existing Dependabot config (approved)                        | Already installed and trusted here; Renovate needs a new GitHub App                                                                 |
| D4 Digest pinning           | Not now; tags only (default)                                            | Digests multiply the copies a bump must touch; revisit after Phase 2                                                                |
| D5 PR split                 | Phase 1 = the open branch's PR; Phases 2 and 3 = one new PR (default)   | Keeps CI runs to two PRs                                                                                                            |

## Not yet specified

- Phase 3: whether the bot reads `${VAR:-image}` defaults — an observable fact, settled by step 3.1's probe, not by a question.
- Phase 4: fog, researched at its pickup.

## Always / Never

- Always: every new check runs inside `npm test` locally; signed commits on a topic branch; PRs into `development`.
- Never: new CI jobs; generated `compose.yaml`; touching your uncommitted `.env.example` edit in the main checkout; LiteLLM before its gate; container DNS changes.

## Progress

| Phase                    | Status                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Close the review      | done — merged in likwidmack/likwid-gaic#40 (4319d35)                                                                                       |
| 2. One source per value  | done on `feat/drift-checks`: 2.1 and 2.2 in `scripts/drift-policy.mjs`; 2.3 found no copies left (Phase 1 had linked them); probe verified |
| 3. Automated image bumps | config on `feat/drift-checks`; first bot run observed after merge                                                                          |
| 4. Model router          | gated                                                                                                                                      |
