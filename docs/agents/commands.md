# Project command contract

The repo's own check commands, read by implementation, review and local verification. Run every command from the
repo root after `bun install --frozen-lockfile`: bun runs the scripts and the tools they start only from there
(`bunfig.toml` is read from the folder bun runs in). The unit tests run on Node (`.nvmrc`), started by
`scripts/vitest-on-node.js`; everything else runs on bun (ADR-0044).

## Full checks

Sources: `package.json` scripts, `.github/workflows/ci.yml` (jobs `checks`, `windows-tests`, `extension-tests`,
`desktop-e2e`, `desktop-e2e-windows`, `webview-e2e`).

```
bun run typecheck
bun run lint
bun run format
bun run l10n:check
bun run adr:check
bun run test
xvfb-run -a bun run test:ext
bun run compile:desktop && bun run --filter @ging/desktop electron:install && xvfb-run -a bun run test:e2e:desktop
bun run compile && bun x --bun playwright install --only-shell chromium && bun run test:e2e:webview
```

On macOS and Windows drop the `xvfb-run -a` prefix.

CI runs `bun run test` on Windows too (`windows-tests`), and the desktop E2E line on Windows as well
(`desktop-e2e-windows`, the whole suite, without `xvfb-run -a`; ADR-0032). Both desktop E2E jobs upload
`apps/desktop/e2e-results` (a failed test's Playwright trace) as an artifact when they fail: the desktop E2E is not run
locally, so that trace is where a failure is read.

## Targeted checks

Sources: `vitest.config.ts` (projects `backend` and `webview`), `package.json` scripts, `apps/*/package.json` and
`packages/*/package.json` scripts.

- One test file: `bun run vitest run <path to .test.ts>`; a whole project: `bun run vitest run --project backend`
  (`packages/core/tests`, `apps/vscode/tests/backend`, `apps/desktop/tests` except `apps/desktop/tests/dom`) or
  `bun run vitest run --project webview` (the webview and DOM suites).
- Typecheck one package: `bun run --filter <package name> typecheck` (`@ging/core`, `@ging/shared`,
  `@ging/webview`, `@ging/desktop`, `ging-git-view`).
- Lint and format the changed files: `bun x oxlint <files>`, `bun x oxfmt --check <files>`.
- Changed `docs/adr/`: `bun run adr:check`. Changed localized strings or `l10n` bundles: `bun run l10n:check`.
- Changed `apps/desktop/src` or `apps/desktop/e2e`: `bun run compile:desktop && bun run test:e2e:desktop`.
- Changed `packages/webview` or `e2e/webview`: `bun run compile && bun run test:e2e:webview`.
- Changed `apps/vscode/src`: `bun run test:ext`.

## Coverage

none

## Failures only

Source: vitest and Playwright CLI options.

`bun run vitest run --reporter=dot <paths>` prints only failures and the summary; Playwright:
`bun x --bun playwright test --reporter=line`. Pass or fail is the command's own exit code.

## Sensitive paths

Sources: the paths below as they exist in the repo.

```
.github/
release-please-config.json
.release-please-manifest.json
scripts/check-adr.js
scripts/check-l10n.js
.oxlintrc.json
.oxfmtrc.jsonc
apps/vscode/package.json
```
