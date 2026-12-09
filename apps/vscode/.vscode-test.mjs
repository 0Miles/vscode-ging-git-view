import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
  // tests/extension/tsconfig.json compiles from the repo root, so the emitted
  // tree mirrors the workspace under tests/out/extension.
  files: "tests/out/extension/apps/vscode/tests/extension/**/*.test.js",
  // The integration tests open the repo root as their workspace.
  workspaceFolder: "../..",
  // CI resolves the stable version once and sets it here, so the copy its
  // cache restored or its download step fetched is the one run, with no
  // lookup of the latest stable on the way (#603).
  version: process.env.VSCODE_TEST_VERSION || "stable"
});
