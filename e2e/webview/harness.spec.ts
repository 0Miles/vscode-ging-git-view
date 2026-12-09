import fs from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { BUILT_AT, desktopPage, HARNESS_OUT, harnessPage } from "./harness";

// The harness's pages the specs load are the ones this run's global setup
// built, never what an earlier build left in out/webview-harness (#603).

/** Every file under `dir`, at any depth. */
function filesUnder(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => path.join(dir, name))
    .filter((file) => fs.statSync(file).isFile());
}

test("every file the pages are loaded from was written by this run's global setup", () => {
  const builtAt = Number(process.env[BUILT_AT]);
  expect(builtAt).toBeGreaterThan(0);
  // A file system may keep times to the second only.
  const since = Math.floor(builtAt / 1000) * 1000;

  const files = filesUnder(HARNESS_OUT);
  expect(files.map((f) => path.relative(HARNESS_OUT, f))).toEqual(
    expect.arrayContaining([
      path.join("vscode", "index.html"),
      path.join("desktop", "index.html"),
      path.join("desktop-settings", "index.html"),
      path.join("desktop-window", "index.html"),
      path.join("desktop-welcome", "index.html")
    ])
  );
  for (const file of files) {
    expect(fs.statSync(file).mtimeMs, file).toBeGreaterThanOrEqual(since);
  }
});

test("a page is refused outside a run whose global setup built it", () => {
  const builtAt = process.env[BUILT_AT];
  delete process.env[BUILT_AT];
  try {
    expect(() => harnessPage("desktop")).toThrow(/not built by this run/);
    expect(() => harnessPage("vscode")).toThrow(/not built by this run/);
    expect(() => desktopPage("settings")).toThrow(/not built by this run/);
  } finally {
    process.env[BUILT_AT] = builtAt;
  }
});
