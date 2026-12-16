import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, type Page, test } from "@playwright/test";

import { diffShown, keepTraceIfFailed, startTrace } from "./diffViewerPage";
import { type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { firstGraphDrawn, focusedTabPage } from "./tabPages";

// The merge editor (#707): a text conflict of a merge stopped on it, opened
// over the Tab's graph and drawn by Monaco — ours and theirs read-only above,
// each against the base, the result below — resolved by ticking the
// incoming side and saved. Real git under the real main process. Which of
// the app's ways into a conflict open it is #704's: the page asks the host
// for it here, as those will.

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let repo: FixtureRepo | null = null;

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  env = isolatedGitEnv(path.join(scratch, "home"));
});

test.afterEach(async () => {
  if (app !== null) await keepTraceIfFailed(app, test.info());
  await app?.close();
  app = null;
  for (const dir of [scratch, repo?.path]) {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
  repo = null;
});

/** git in the fixture repository, as the test runs it. */
const gitIn =
  (dir: string) =>
  (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();

/** The fixture's `feature` merged into `main`, stopped on the conflict both
 *  make in file.txt — before the app starts, so no read of the app's races
 *  the test's writes. Ours is "Third commit", theirs "Feature commit", the
 *  base "Second commit". */
function conflictedMerge(): FixtureRepo {
  const fixture = makeFixtureRepo(env);
  const git = gitIn(fixture.path);
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  const merge = spawnSync("git", ["merge", "feature"], { cwd: fixture.path, env });
  expect(merge.status, "the merge stops on its conflict").not.toBe(0);
  expect(git("diff", "--name-only", "--diff-filter=U")).toBe("file.txt");
  return fixture;
}

async function launch(fixture: FixtureRepo): Promise<Page> {
  const userData = path.join(scratch, "userData");
  mkdirSync(userData, { recursive: true });
  writeFileSync(path.join(userData, "settings.json"), "{}");
  app = await launchApp(
    ["--lang=en-US", APP_DIR, `--user-data-dir=${userData}`, "--repo", fixture.path],
    env
  );
  await startTrace(app);
  const page = await focusedTabPage(app);
  await firstGraphDrawn(page, fixture.commits.length);
  return page;
}

/** Every error the page reports on its console, and every uncaught one. */
function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  return errors;
}

/** Ask the host for `file`'s merge editor, as the page's ways into a
 *  conflict do (#704). */
const openMergeEditor = (page: Page, file: string) =>
  page.evaluate((asked) => {
    (globalThis as unknown as { acquireVsCodeApi(): { postMessage(m: unknown): void } })
      .acquireVsCodeApi()
      .postMessage({ command: "mergeEditorOpen", path: asked });
  }, file);

test("a text conflict resolved in the merge editor by taking the incoming side is written and no longer conflicted", async () => {
  repo = conflictedMerge();
  const git = gitIn(repo.path);
  const page = await launch(repo);
  const errors = pageErrors(page);

  await openMergeEditor(page, "file.txt");

  // The page's first editor: it loads Monaco first.
  await diffShown(page);
  const viewer = page.locator("#diffViewer");
  await expect(viewer.locator(".diffViewerTitle")).toHaveText("Merging file.txt");
  await expect(viewer.locator(".diffViewerRemaining")).toHaveText("1 conflict left");
  // Ours and theirs, each drawn against the base; the result with the
  // conflict left in it, marked unresolved.
  // Each editor's own lines: not the base's lines an inline diff shows
  // deleted, in a view zone that is a `.view-lines` too.
  const lines = (pane: string) =>
    viewer.locator(`.mergeViewer-${pane} .editor.modified .lines-content > .view-lines`);
  await expect(lines("ours")).toContainText("Third commit");
  await expect(lines("theirs")).toContainText("Feature commit");
  const result = viewer.locator(".mergeViewer-result .lines-content > .view-lines");
  // The result starts as the working tree's file: git's own markers.
  await expect(result).toContainText("<<<<<<< HEAD");
  await expect(viewer.locator(".mergeViewer-result .mergeViewerUnresolved").first()).toBeAttached();

  // The incoming side taken: the conflict's lines are theirs.
  const incoming = viewer.locator(
    '.mergeViewer-theirs input[data-side="theirs"][data-conflict="0"]'
  );
  await expect(incoming).toHaveAttribute("aria-label", "Accept Incoming: conflict 1 of 1");
  await incoming.check();
  await expect(viewer.locator(".diffViewerRemaining")).toHaveText("No conflicts left");
  await expect(result).toContainText("Feature commit");
  await expect(result).not.toContainText("<<<<<<<");

  // Saved: no marker left, so nothing asked; the panel closes.
  await viewer.getByRole("button", { name: "Save and Mark Resolved" }).click();
  await expect(viewer).toBeHidden();

  expect(readFileSync(path.join(repo.path, "file.txt"), "utf8")).toBe("Feature commit\n");
  expect(git("diff", "--name-only", "--diff-filter=U")).toBe("");
  expect(git("ls-files", "-u")).toBe("");
  // Staged as resolved: the index holds the result.
  expect(git("show", ":file.txt")).toBe("Feature commit");
  expect(errors).toEqual([]);
});
