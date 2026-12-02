# Review follow-ups design

**Date:** 2026-12-01
**Status:** approved for implementation (branch `fix/review-gateway-guards`)
**Source:** the 2026-12-01 documentation, code, and architecture review. Its
high- and medium-severity code findings are already fixed on this branch
(commits `766fc7a`..`6bc7d3c`). This spec covers what remains.

## Goals

1. **Gateway observability.** Caddy writes a JSON access log for every site to
   `RUNTIME_ROOT/caddy/data/access.log` (container path `/data/access.log`),
   rolled at 10 MiB, keeping 5 files. Request bodies are never logged, and
   credentials stay redacted (Caddy's default; `log_credentials` is never set).
2. **Cross-site write guard.** Caddy answers `403` to any request whose method is
   not `GET`, `HEAD`, or `OPTIONS` and whose `Origin` header is present and is
   not `https://<the request's Host header>`. Requests without `Origin` (SDKs,
   curl) and same-origin browser UIs are unaffected. Clients that send their own
   `Origin` (VS Code webviews `vscode-webview://`, Electron/Tauri/Obsidian
   `app://`, `tauri://`) are blocked on writes; the workaround is a client that
   sends no `Origin` or a local edit of the `@cross_site_write` expression. An
   allowlist is a planned follow-up. The block must not
   reach `handle_errors`, which would forward it to Ollama on `:8443`.
3. **Safer fork updates.** `npm run repos:update` fast-forwards a fork only when
   its checked-out branch is the upstream default branch.
4. **Modelfile input validation.** `create-gpu-model.sh` rejects non-numeric
   `--context-size`, `--batch-size`, and `--num-threads`.
5. **Smoke matrix resilience.** `npm run stack -- smoke --run` records a failed
   profile switch as a failed step and continues, then prints its summary.
6. **Documentation accuracy.** Docs match `config/*.json`, `compose.yaml`, and
   `package.json`; stale plans are marked historical; values are linked, not
   copied.

## Documentation findings in scope

| ID  | Finding                                                                                   |
| --- | ----------------------------------------------------------------------------------------- |
| D2  | "five managed forks" in AGENTS.md, README.md, docs/architecture.md; repos.json has 9      |
| D3  | `config/accounts.json` `forkOwner.repositories` lists 5 of the 9 `tamaramack` repos       |
| D4  | Reference checkout path `E:\git\_lk\forkedAI` in AGENTS.md, setup guides, `.env.example`  |
| D5  | docs/network-security.md port list omits 8448 (Ollama)                                    |
| D6  | docs/network-security.md hard-codes `caddy:2.11.4-alpine` instead of `CADDY_IMAGE`        |
| D8  | `.env.example` sets `GAIC_GPU_POWER_LIMIT_PERCENT=85`, which has no effect from `.env`    |
| D10 | Specs/plans under docs/superpowers and docs/plans read as pending; docs/plans not indexed |
| D11 | Three broken relative links in the public-skills-directory plan                           |
| D12 | Storage roots, Ollama env table, and test-file list copied instead of linked              |
| D13 | README documentation index omits node-setup and cicd                                      |
| C1  | docs/localai-docker-setup.md:109 is one ~1,000-character paragraph                        |

## Decisions

- The canonical hub checkout is `E:\git\_lk\likwid-gaic` (WSL
  `/mnt/e/git/_lk/likwid-gaic`). AGENTS.md may mention `forkedAI` once as a
  legacy clone of the same repository.
- Links into the `gaic-skills-directory` repository become code spans that name
  that repository, because this repo cannot resolve them.

## Out of scope (deferred, with reasons)

- **Container DNS default (8.8.8.8).** Changing it is a privacy-versus-reliability
  policy call for the owner; Docker's embedded resolver cannot be selected by an
  empty Compose default.
- **Digest pinning of images.** Touches every image reference and the update
  workflow; needs its own design.
- **The uncommitted `.env.example` storage-root edit** in the main checkout. It
  belongs to the owner and is not on this branch.
