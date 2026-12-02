# Continuous integration

`development` is the default integration branch. `main` is the release branch.
GitHub Actions runs **local parity** on pull requests to both. This hub has
no continuous deployment: it does not publish images, deploy environments, or
re-run a CD pipeline after merge.

## Flow

```text
PR → development (default/integration) | main (release)
  → CI (Local parity: npm ci, npm test)
```

`npm test` runs configuration validation (`npm run check`) and Node unit tests
(`npm run test:unit`, which runs the `scripts/*.test.mjs` files listed in
[package.json](../package.json)).

Workstation Docker, GPU, and storage checks stay local (`npm run stack:doctor`,
`npm run stack:config`). They are not GitHub Actions jobs.

GitHub does not start `pull_request` workflows while a PR has merge conflicts.
Resolve conflicts against the base branch and push so Local parity can run.

## Dependency updates

[Dependabot](../.github/dependabot.yml) opens one grouped PR a month for each
ecosystem: npm, GitHub Actions, Docker images in `docker/*.Dockerfile`, and
images in the Compose files. Each PR runs Local parity like any other.

Image tags are copied into `.env.example`, `scripts/docker.mjs` and some docs.
`npm test`'s drift check fails a bot PR that bumps a pin but leaves a copy
behind. Fix the named copies on the bot's branch, push once, and merge. The
LocalAI GPU tag (`compose.yaml`) and CPU tag (`compose.cpu.yaml`) must keep the
same version.

Dependabot reads its configuration from the default branch only, so which pins
it recognizes (for example `${VAR:-image}` defaults or `ARG` image defaults) is
seen on its first run after merge. Record the result in the
[program plan](plans/2026-12-01-002-process-integration-program.md).

## Required check

The job name is `Local parity`. Status-check names must match that string
exactly if branch rulesets require CI.

## Skip-CI (required checks still green)

The workflow **runs** and exits successfully when **any** of these are true:

| Signal        | Example              |
| ------------- | -------------------- |
| Branch prefix | `ci/version-bump-*`  |
| PR label      | `skip-ci`            |
| PR title      | `[skip ci]` in title |

Do not put `[skip ci]` in **commit** messages. GitHub then skips every
workflow, so required checks never report.

Prefer squash merge with title = PR title and a blank squash body so old
commit subjects cannot reintroduce skip tokens.

## What CI does not run

- Docker Compose `up`, image builds, or GPU tests
- Model downloads
- Deploy, release, or environment promotion
