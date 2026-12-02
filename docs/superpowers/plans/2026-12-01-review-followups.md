# Review Follow-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the remaining review findings: gateway access log and cross-site write guard, three low-severity script fixes, and documentation accuracy.

**Architecture:** Gateway behavior lives in the shared `(local_security)` snippet of `docker/Caddyfile`, so every site inherits it; `scripts/validate.mjs` pins it with string checks. Script fixes put decision logic in pure, tested helpers (pattern: `scripts/*-policy.mjs` + `*.test.mjs`). Docs link to `config/*.json`, `compose.yaml`, and `package.json` instead of copying values.

**Tech Stack:** Node ≥20 ESM scripts, `node --test`, Docker Compose, Caddy 2.11.4, Bash, Markdown.

**Spec:** `docs/superpowers/specs/2026-12-01-review-followups-design.md`

## Global Constraints

- Work only in `E:\dev\.worktrees\likwid-gaic-review-fixes` on branch `fix/review-gateway-guards`. Never touch `E:\git\_lk\likwid-gaic` (it holds the owner's uncommitted `.env.example` edit) or any managed fork.
- Every commit is signed (`git log -1 --format=%G?` prints `G`). Never use `--no-verify` or `--no-gpg-sign`. Do not push.
- LF line endings; U.S. English; no new npm dependencies; JavaScript is ESM `.js`/`.mjs` matching the existing `scripts/` files.
- `npm test` must pass after every task. Run `npm run stack:config` after any change to `compose.yaml` or `docker/Caddyfile`.
- Docker use is limited to the local image `caddy:2.11.4-alpine` in throwaway containers you name `gaic-caddy-probe*`, with `--network none`; remove them with `docker rm -f <name>` when done. Never pull images, never run `npm run stack -- up|switch|down|build|pull|smoke --run`, never run `npm run gpu:cap-power -- --apply`, never run `npm run repos:update`.
- Docs must link to the source of truth (`config/*.json`, `compose.yaml`, `.env.example`, `package.json`) rather than copy its values (AGENTS.md rule).
- New test files are added to the `test:unit` script in `package.json`.

## Review Focus

- A browser UI on its own origin (Comfy editor on `https://localhost:8446` posting to `:8446`) must keep working after the cross-site guard — Task 2 probe checks same-origin `POST` is not `403`.
- SDK clients that send no `Origin` header must never be blocked — Task 2 probe checks `POST` without `Origin`.
- A blocked request on `:8443` must not fall through to the Ollama `handle_errors` fallback — Task 2 probe checks the status is exactly `403`.
- A fork on its default branch must still update; detached HEAD and dirty trees stay refused — Task 3 tests.
- A Modelfile value with an embedded newline must be rejected, not written — Task 4 probe.

---

### Task 1: Gateway access log and network-security doc accuracy

**Files:**

- Modify: `docker/Caddyfile` (`(local_security)` snippet)
- Modify: `scripts/validate.mjs` (Caddy checks near the existing `tls internal` / `admin off` check)
- Modify: `docs/network-security.md:60-100`

**Interfaces:**

- Produces: `(local_security)` containing a `log` block; later tasks add to the same snippet.

- [ ] **Step 1: Add the failing validation checks** to `scripts/validate.mjs`, next to the existing `tls internal` check. Fail with a clear message unless the `(local_security)` snippet text contains all of: `log {`, `output file /data/access.log`, `roll_size 10MiB`, `roll_keep 5`, `format json`. Also fail if the Caddyfile contains `log_credentials`.

- [ ] **Step 2: Run** `npm run check`. Expected: FAIL naming the missing access-log setting.

- [ ] **Step 3: Add the `log` block** inside `(local_security)`: output file `/data/access.log` with `roll_size 10MiB` and `roll_keep 5`, `format json`. Do not set `log_credentials`.

- [ ] **Step 4: Verify** `npm test` passes, `npm run stack:config` exits 0, and the offline validation prints `Valid configuration`:

```bash
MSYS_NO_PATHCONV=1 docker run --rm --network none \
  -v "$(pwd -W)/docker/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -v "$(pwd -W)/docker/gateway-auth.empty.caddy:/etc/caddy/snippets/gateway-auth.caddy:ro" \
  caddy:2.11.4-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
```

- [ ] **Step 5: Update `docs/network-security.md`:**
  - The port sentence lists Ollama on 8448 and links [config/stack.json](../config/stack.json) as the port source.
  - The `hash-password` example uses `${CADDY_IMAGE}` with one line saying the tag comes from `CADDY_IMAGE` in [.env.example](../.env.example).
  - Step 3 of the follow-up says `basic_auth`.
  - The guard sentence says `basic_auth` and that it reads `GAIC_BIND_ADDRESS` from the shell or `.env`.
  - A short "Access log" paragraph: path `RUNTIME_ROOT/caddy/data/access.log`, JSON, rolled at 10 MiB × 5, no request bodies, credentials redacted.

- [ ] **Step 6: Commit** `feat(gateway): add a rolled JSON access log to every Caddy site`.

### Task 2: Cross-site write guard

**Files:**

- Modify: `docker/Caddyfile` (`(local_security)` snippet)
- Modify: `scripts/validate.mjs`
- Modify: `docs/network-security.md` (new paragraph)

**Interfaces:**

- Consumes: the `(local_security)` snippet from Task 1.

- [ ] **Step 1: Add the failing validation check:** the `(local_security)` snippet must define a named matcher `@cross_site_write` and contain a `respond @cross_site_write` line with status `403`. Fail if any line uses `error @cross_site_write` (it would trigger `handle_errors` and reach Ollama).

- [ ] **Step 2: Run** `npm run check`. Expected: FAIL naming the missing guard.

- [ ] **Step 3: Implement the matcher and response** in `(local_security)`. The matcher is true when the method is not `GET`, `HEAD`, or `OPTIONS`, and an `Origin` header is present and differs from `https://` + the request host with port (`{http.request.hostport}`). A CEL `expression` matcher is the expected form. Respond `403` with body `cross-site request blocked`.

- [ ] **Step 4: Run the runtime probe.** Start a throwaway gateway with no backends:

```bash
MSYS_NO_PATHCONV=1 docker run -d --name gaic-caddy-probe --network none \
  -v "$(pwd -W)/docker/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -v "$(pwd -W)/docker/gateway-auth.empty.caddy:/etc/caddy/snippets/gateway-auth.caddy:ro" \
  caddy:2.11.4-alpine
```

Then use `docker exec gaic-caddy-probe wget -S --no-check-certificate -O- ...` (busybox wget; status is in the `-S` headers) against `https://localhost:8443/v1/chat/completions` and `https://localhost:8446/prompt`. Expected statuses:

| Request                                              | Expected                              |
| ---------------------------------------------------- | ------------------------------------- |
| `POST` with `Origin: https://evil.example` to 8443   | exactly `403`                         |
| `POST` with `Origin: https://evil.example` to 8446   | exactly `403`                         |
| `POST` with `Origin: https://localhost:8446` to 8446 | not `403` (a 502 is fine: no backend) |
| `POST` with no `Origin` to 8443                      | not `403`                             |
| `GET` with `Origin: https://evil.example` to 8443    | not `403`                             |

Remove the container with `docker rm -f gaic-caddy-probe`. Put the five observed statuses in the report.

- [ ] **Step 5: Run** `npm test` and `npm run stack:config`. Expected: pass.

- [ ] **Step 6: Document** in `docs/network-security.md` a short "Cross-site write guard" paragraph: what is blocked, that SDKs without `Origin` and same-origin UIs are unaffected, and that a LAN `GATEWAY_HOSTNAME` still works because the check uses the request host.

- [ ] **Step 7: Commit** `feat(gateway): block cross-site writes by Origin header`.

### Task 3: `repos:update` refuses non-default branches

**Files:**

- Create: `scripts/repo-policy.mjs`
- Create: `scripts/repo-policy.test.mjs`
- Modify: `scripts/repos.mjs:44-50`, `package.json` (`test:unit`)

**Interfaces:**

- Produces: `export function assertUpdatable({ branch, upstreamDefault, dirty })` in `scripts/repo-policy.mjs`. It returns nothing and throws `Error` with a message containing the fork's branch and the upstream default.

- [ ] **Step 1: Write the failing tests** in `scripts/repo-policy.test.mjs`:

```js
assert.doesNotThrow(() =>
  assertUpdatable({ branch: "main", upstreamDefault: "main", dirty: false }),
);
assert.throws(
  () =>
    assertUpdatable({
      branch: "feat/x",
      upstreamDefault: "main",
      dirty: false,
    }),
  /feat\/x.*main|main.*feat\/x/,
);
assert.throws(
  () =>
    assertUpdatable({
      branch: "(detached)",
      upstreamDefault: "main",
      dirty: false,
    }),
  /detached/,
);
assert.throws(
  () =>
    assertUpdatable({ branch: "main", upstreamDefault: "main", dirty: true }),
  /dirty/,
);
assert.throws(
  () =>
    assertUpdatable({
      branch: "master",
      upstreamDefault: "main",
      dirty: false,
    }),
  /master/,
);
```

- [ ] **Step 2: Run** `node --test scripts/repo-policy.test.mjs`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement `assertUpdatable`.** Check order: dirty, then detached, then branch mismatch. Replace the two inline checks in `repos.mjs`'s `update` branch with one call; `status` and `fetch` are unchanged. Add the test file to `test:unit`.

- [ ] **Step 4: Run** `npm test`. Expected: pass. Also run `node --check scripts/repos.mjs`.

- [ ] **Step 5: Commit** `fix(repos): fast-forward forks only on the upstream default branch`.

### Task 4: Validate numeric Modelfile options

**Files:**

- Modify: `scripts/host-ollama/create-gpu-model.sh` (validation block near lines 236-245)

This host has a real `ollama` on PATH. A valid invocation of this script runs `ollama show` and `ollama create`, so **only ever run it with an invalid value** that must exit before those calls, plus `--help` and `bash -n`.

- [ ] **Step 1: Probe the current behavior.** Run `bash scripts/host-ollama/create-gpu-model.sh -m x -v 1b --context-size abc --vram 8` and record that it does not reject `abc`. Stop the run with Ctrl-C if it gets past validation; in a non-interactive shell, wrap it in `timeout 5`.

- [ ] **Step 2: Add validation.**
  - Use the same pattern and message style as `--monitors` and `--vram`: `^[0-9]+$`, at least 1, `print_error "Invalid --<flag> value: ${VALUE}"`, exit 1.
  - Apply it to `--context-size`, `--batch-size`, and `--num-threads`, next to the existing checks (after argument parsing, before any Modelfile text is built).
  - Move the `command -v ollama` check (currently before argument parsing) to just after the validation block. That way, bad input fails the same way on hosts with and without Ollama, and `--help` works without Ollama.

- [ ] **Step 3: Verify** that each of these exits non-zero with the matching `Invalid --…` message before calling `ollama`:
  - `--context-size abc`
  - `--batch-size ''`
  - `--num-threads 0`
  - `--context-size $'4096\nPARAMETER x 1'`

  Also run `bash -n scripts/host-ollama/create-gpu-model.sh`. Put the observed outputs in the report.

- [ ] **Step 4: Commit** `fix(host-ollama): reject non-numeric Modelfile sizes`.

### Task 5: Smoke matrix survives a failed profile switch

**Files:**

- Modify: `scripts/docker.mjs` (`run`, `compose`, `switchProfile`, `runSmokeMatrix`)

**Interfaces:**

- Produces: an `exitOnFailure` option (default `true`) on `run()`. With `false`, `run()` throws `Error("<program> exited with <status>")` instead of calling `process.exit`. `switchProfile(profile, { ..., throwOnFailure = false })` passes it through to every `compose()` call it makes.

- [ ] **Step 1: Implement the option.** Existing callers keep today's behavior. In `runSmokeMatrix`, call `switchProfile(item.profile, { throwOnFailure: true })` inside `try`. On error, print `FAIL  switch <profile>: <message>`, count a failure, and `continue` to the next step. The existing summary and exit code then cover it.

- [ ] **Step 2: Verify:**
  - `node --check scripts/docker.mjs` passes.
  - `npm test` passes.
  - `node scripts/docker.mjs smoke` (checklist only; it does not start services) prints the matrix as before.

  Do not run `smoke --run`. In the report, quote the changed `runSmokeMatrix` loop.

- [ ] **Step 3: Commit** `fix(stack): keep smoke --run going after a failed profile switch`.

### Task 6: Fork identity and checkout path

**Files:**

- Modify: `config/accounts.json`, `scripts/validate.mjs`
- Modify: `AGENTS.md:11,39-41`, `README.md:56`, `docs/architecture.md:13`
- Modify: `docs/comfyui-docker-setup.md:43,79`, `docs/privategpt-docker-setup.md:31`, `docs/stable-diffusion-docker-setup.md:30`, `.env.example:13`

- [ ] **Step 1: Add the failing check** to `validate.mjs`: the set of `forkOwner.repositories` in `config/accounts.json` must equal the set of `tamaramack/<name>` derived from each `github` URL in `config/repos.json`. Error message: `accounts.json forkOwner.repositories does not match config/repos.json`.

- [ ] **Step 2: Run** `npm run check`. Expected: FAIL with that message.

- [ ] **Step 3: Add the four skill forks** (`agent-skills-pr`, `matt-skills-pr`, `superpowers-pr`, `ui-ux-pro-max-skill-pr`) to `forkOwner.repositories`, keeping the existing order first.

- [ ] **Step 4: Fix the wording.** Replace "five managed forks" with "five managed AI forks plus four agent-skills forks (see [config/repos.json](…))", using a correct relative link in each file. In `docs/architecture.md`, the table cell reads "Managed fork identities (AI and agent-skills) and Windows / WSL / POSIX source paths".

- [ ] **Step 5: Fix the checkout path.**
  - Replace `E:\git\_lk\forkedAI` with `E:\git\_lk\likwid-gaic` in the three setup guides and `.env.example:13` (keep the `~/git/likwid-gaic` POSIX example).
  - In AGENTS.md, set the reference Windows path to `E:\git\_lk\likwid-gaic` and the WSL path to `/mnt/e/git/_lk/likwid-gaic`, with one clause noting that `E:\git\_lk\forkedAI` may still exist as a legacy clone of the same repository.
  - Leave storage paths such as `D:\forkedAI` and `E:\data\forkedAI` unchanged: they are storage roots, not the checkout.

- [ ] **Step 6: Run** `npm test`. Expected: pass (it includes the Markdown link check).

- [ ] **Step 7: Commit** `docs: fork inventory and canonical checkout path match config`.

### Task 7: Mark design history and fix indexes

**Files:**

- Modify: the six files in `docs/superpowers/plans/` and `docs/plans/2026-08-30-001-feature-unified-inference-api-plan.md`
- Modify: the nine files in `docs/superpowers/specs/` except `2026-12-01-review-followups-design.md`
- Modify: `docs/README.md` ("Design history"), `README.md` (documentation index table near line 283)

- [ ] **Step 1: Add a status banner.** In each historical plan and spec, directly under the H1, add one blockquote line: `> **Status:** implemented — historical record; see [docs/README.md](<relative>) for current guides.` Use a correct relative link. For any file whose feature you cannot confirm shipped (check for its named script, config key, or file), use `> **Status:** historical — not confirmed as implemented.` and list it in the report. Do not edit checkboxes or bodies.

- [ ] **Step 2: Fix the broken links.** In `docs/superpowers/plans/2026-09-08-public-skills-directory.md`, turn the three relative links to `skills/single-gpu-profile-switching/SKILL.md`, `CONTRIBUTING.md`, and `LICENSE` into code spans followed by "(in the `gaic-skills-directory` repository)".

- [ ] **Step 3: Update the indexes.**
  - `docs/README.md` "Design history" names both `docs/superpowers/` and `docs/plans/` as historical.
  - `README.md`'s documentation table gains [Node.js setup](docs/node-setup.md) and [Continuous integration](docs/cicd.md), in the rows that best fit.

- [ ] **Step 4: Run** `npm test` (the Markdown link check). Expected: pass.

- [ ] **Step 5: Commit** `docs: mark specs and plans as historical; complete doc indexes`.

### Task 8: Link instead of copy; readability

**Files:**

- Modify: `docs/comfyui-docker-setup.md:55-58,150-160`, `docs/models.md:~118`, `docs/container-operations.md:~359`, `.agents/skills/gaic-model-storage/SKILL.md:~10-16`
- Modify: `docs/resource-utilization.md:~159-163` (Ollama env table), `docs/localai-docker-setup.md:109`, `docs/container-operations.md:136,140,142,160`, `.env.example:~87`

- [ ] **Step 1: Storage roots.** Wherever a doc repeats storage-root paths as a table or block, replace it with one sentence plus a link to [config/storage.json](…) (and the npm runner's resolution in `scripts/paths.mjs`). Keep at most one illustrative Windows example in `docs/architecture.md`, which already describes the C:/D:/E: layout in prose. The skill file keeps its role column but drops the literal paths in favor of the `storage.json` role keys.

- [ ] **Step 2: Ollama env table.** `docs/ollama-docker-setup.md` keeps its table. `docs/resource-utilization.md` replaces its copy with a link to that table and to `compose.yaml`.

- [ ] **Step 3: Power-cap value.** In `.env.example`, comment out `GAIC_GPU_POWER_LIMIT_PERCENT=85` as `# GAIC_GPU_POWER_LIMIT_PERCENT=85  # reference only; set in the shell`. Keep the comment block above it.

- [ ] **Step 4: Readability.**
  - Split `docs/localai-docker-setup.md:109` into a short lead sentence plus bullets: image, port, storage, healthcheck, CUDA pin, API-key policy. Keep every fact.
  - Break the long single-line paragraphs at `docs/container-operations.md:136,140,142,160` into lines of 80 characters or fewer, or bullets, without changing meaning.

- [ ] **Step 5: Run** `npm test`. Expected: pass. Confirm the Compose-variable coverage check still accepts `.env.example`; if it requires the key to be uncommented, keep the line active with the `reference only` comment instead, and record that in the report.

- [ ] **Step 6: Commit** `docs: link storage and env values to their source; split dense paragraphs`.
