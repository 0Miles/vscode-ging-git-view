# Project command contract

The repo's own check commands, read by implementation, review and local verification. Run every command from the
repo root after `pnpm install --frozen-lockfile`.

## Full checks

Sources: `package.json` scripts, `.github/workflows/ci.yml` (jobs `checks`, `extension-tests`, `desktop-e2e`,
`webview-e2e`).

```
pnpm run typecheck
pnpm run lint
pnpm run format
pnpm run l10n:check
pnpm run adr:check
pnpm run test
xvfb-run -a pnpm run test:ext
pnpm run compile:desktop && pnpm --filter @ging/desktop exec install-electron && xvfb-run -a pnpm run test:e2e:desktop
pnpm run compile && pnpm exec playwright install --only-shell chromium && pnpm run test:e2e:webview
```

On macOS and Windows drop the `xvfb-run -a` prefix.

## Targeted checks

Sources: `vitest.config.ts` (projects `backend` and `webview`), `package.json` scripts, `apps/*/package.json` and
`packages/*/package.json` scripts.

- One test file: `pnpm exec vitest run <path to .test.ts>`; a whole project: `pnpm exec vitest run --project backend`
  (`packages/core/tests`, `apps/vscode/tests/backend`, `apps/desktop/tests` except `apps/desktop/tests/dom`) or
  `pnpm exec vitest run --project webview` (the webview and DOM suites).
- Typecheck one package: `pnpm --filter <package name> run typecheck` (`@ging/core`, `@ging/shared`,
  `@ging/webview`, `@ging/desktop`, `ging-git-view`).
- Lint and format the changed files: `pnpm exec oxlint <files>`, `pnpm exec oxfmt --check <files>`.
- Changed `docs/adr/`: `pnpm run adr:check`. Changed localized strings or `l10n` bundles: `pnpm run l10n:check`.
- Changed `apps/desktop/src` or `apps/desktop/e2e`: `pnpm run compile:desktop && pnpm run test:e2e:desktop`.
- Changed `packages/webview` or `e2e/webview`: `pnpm run compile && pnpm run test:e2e:webview`.
- Changed `apps/vscode/src`: `pnpm run test:ext`.

## Coverage

none

## Failures only

Source: vitest and Playwright CLI options.

`pnpm exec vitest run --reporter=dot <paths>` prints only failures and the summary; Playwright:
`pnpm exec playwright test --reporter=line`. Pass or fail is the command's own exit code.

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
