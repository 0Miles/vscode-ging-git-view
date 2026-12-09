import { buildPages } from "./harness";

/**
 * Every spec's pages, built once before any spec runs: the specs only load
 * them, so they can run side by side without one rewriting a page another is
 * loading. The folder is emptied first and the specs refuse a page this setup
 * did not build (buildPages in harness.ts), so no spec tests an earlier build
 * (#603). The VS Code entry's page needs `pnpm run compile` first.
 */
export default async function globalSetup(): Promise<void> {
  await buildPages();
}
