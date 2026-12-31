import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, type Page, test } from "@playwright/test";

import { cleanupSteps, recordCleanupSteps } from "./cleanupSteps";
import { datedGit, type FixtureRepo, isolatedGitEnv, makeFixtureRepo } from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { answerMessageBoxes, messageBoxes } from "./mainProcess";
import { firstGraphDrawn, focusedTabPage, stripTabs, windowPage } from "./tabPages";

// The worktree cleanup dialog (#759), from the Worktrees view's Clean Up to
// its summary, on real worktrees: what is listed and ticked is core's (#757),
// what is removed the batch's (#758), what is deleted the graph's batch
// delete; what they did is read off git and the disk (ADR-0032).

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let repo: FixtureRepo;
/** The worktrees a test added beside the repository. */
let alsoMade: string[] = [];

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo.path, env, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();
/** Where a worktree `name` goes, spelled as git lists it. */
const at = (name: string) => `${realpathSync.native(repo.path)}-${name}`.replace(/\\/g, "/");
const mainAt = () => realpathSync.native(repo.path).replace(/\\/g, "/");

/** A worktree `name` beside the repository, on a new branch `name` at `from`. */
function addWorktree(name: string, from: string): string {
  const folder = at(name);
  alsoMade.push(folder);
  git("worktree", "add", "-b", name, folder, from);
  return folder;
}

async function launch(): Promise<Page> {
  app = await launchApp(
    [
      "--lang=en-US",
      APP_DIR,
      `--user-data-dir=${path.join(scratch, "userData")}`,
      "--repo",
      repo.path
    ],
    env
  );
  const page = await focusedTabPage(app);
  await firstGraphDrawn(page);
  return page;
}

/** Close the app: nothing it logged was an error. */
async function closeWithoutErrors() {
  await app?.close();
  app = null;
  const logged = readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
}

/** The Worktrees view's "…" menu's Clean Up Worktrees…, the menu opened. */
async function cleanUp(page: Page) {
  await page.locator('#worktreesView .sideViewActions [data-action="more"]').click();
  return page.locator("#contextMenu .contextMenuItem", { hasText: "Clean Up Worktrees…" });
}
const dialog = (page: Page) => page.locator("#worktreeCleanup");
const tick = (page: Page, folder: string) => dialog(page).locator(`input[data-path="${folder}"]`);
const row = (page: Page, folder: string) =>
  page.locator(`#worktreesView .sideViewRow[data-path="${folder}"]`);
const result = (page: Page, folder: string) => dialog(page).locator(`li[data-path="${folder}"]`);

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  env = isolatedGitEnv(path.join(scratch, "home"));
  repo = makeFixtureRepo(env);
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  rmSync(scratch, { recursive: true, force: true });
  for (const folder of alsoMade) rmSync(folder, { recursive: true, force: true });
  alsoMade = [];
  rmSync(repo.path, { recursive: true, force: true });
});

test("Clean Up ticks the merged worktrees, finds the squash merged one by itself, removes what is ticked and deletes the branches", async () => {
  const merged = addWorktree("merged", "main~1");
  const dirty = addWorktree("dirty", "main~1");
  writeFileSync(path.join(dirty, "untracked.txt"), "not committed\n");
  const locked = addWorktree("locked", "main~1");
  git("worktree", "lock", locked);
  // Squash merged: its one change is on main in another commit.
  const squashed = addWorktree("squashed", "main");
  writeFileSync(path.join(squashed, "squashed.txt"), "squashed\n");
  datedGit(squashed, env, 1_700_001_100)("add", "squashed.txt");
  datedGit(squashed, env, 1_700_001_100)("commit", "-m", "Squash me");
  git("merge", "--squash", "squashed");
  datedGit(repo.path, env, 1_700_002_000)("commit", "-m", "Squashed (#1)");
  // Not merged, and of 2023: idle only.
  const idle = at("idle");
  alsoMade.push(idle);
  git("worktree", "add", idle, "feature");
  // A folder a link in the worktree points to is not the worktree's.
  const precious = path.join(scratch, "precious");
  execFileSync("git", ["init", "--template=", precious], { env, stdio: "ignore" });
  writeFileSync(path.join(precious, "keep.txt"), "keep\n");
  symlinkSync(precious, path.join(merged, "link"), "junction");
  writeFileSync(path.join(repo.path, ".git", "info-exclude"), "link\n");
  git("config", "core.excludesFile", path.join(repo.path, ".git", "info-exclude"));

  const page = await launch();
  await (await cleanUp(page)).click();
  await expect(dialog(page)).toBeVisible();
  // The deep check runs unasked, and adds the row it finds, ticked.
  await expect(tick(page, squashed)).toBeChecked();
  await expect(tick(page, merged)).toBeChecked();
  await expect(tick(page, idle)).not.toBeChecked();
  await expect(tick(page, dirty)).not.toBeChecked();
  await expect(tick(page, locked)).toHaveCount(0);
  await expect(tick(page, mainAt())).toHaveCount(0);
  await expect(dialog(page)).toContainText(
    "Its uncommitted changes and untracked files will be lost."
  );

  await tick(page, dirty).check();
  await page.locator("#worktreeCleanupDeleteBranches").check();
  await page.evaluate(recordCleanupSteps);
  await dialog(page).locator('[data-action="remove"]').click();

  // Each step waited for by itself: the batch is many git runs in turn, and one
  // wait for its end would not say which of them it stopped at (#804).
  for (const step of [
    "cleanup dialog: running",
    `${merged}: removed`,
    `${dirty}: removed`,
    `${squashed}: removed`,
    // The batch is over, and the branches are the graph's to delete.
    "cleanup dialog: closed",
    "force offer"
  ]) {
    // eslint-disable-next-line no-await-in-loop -- in turn: the first that does not come is named
    await expect
      .poll(() => page.evaluate(cleanupSteps), `the batch did not get to "${step}"`)
      .toContainEqual(expect.objectContaining({ step }));
  }
  // No second question but the graph's own force round, for the branch git
  // cannot see merged.
  await expect(page.locator("#batchRetryOffer")).toContainText("squashed");
  await expect(dialog(page)).toBeHidden();
  await page.locator("#dialogAction").click();

  await expect(dialog(page)).toHaveAttribute("data-phase", "done");
  await Promise.all(
    [
      [merged, "merged"],
      [dirty, "dirty"],
      [squashed, "squashed"]
    ].map(async ([folder, branch]) => {
      await expect(result(page, folder)).toHaveAttribute("data-outcome", "removed");
      await expect(result(page, folder)).toContainText(`Branch ${branch} deleted`);
      expect(existsSync(folder)).toBe(false);
    })
  );
  expect(readFileSync(path.join(precious, "keep.txt"), "utf8")).toBe("keep\n");
  const listed = git("worktree", "list", "--porcelain");
  expect(listed).toContain(`worktree ${idle}\n`);
  expect(listed).toContain(`worktree ${locked}\n`);
  expect(listed).not.toContain(`worktree ${merged}\n`);
  expect(git("branch", "--format=%(refname:short)").split("\n").toSorted()).toEqual([
    "feature",
    "locked",
    "main"
  ]);

  await dialog(page).locator('[data-action="close"]').click();
  await expect(dialog(page)).toBeHidden();
  await closeWithoutErrors();
});

test("removing the current worktree and one open in its own Tab takes the Tab back to the main one, closes the other, and sums up there", async () => {
  const current = addWorktree("current", "main~1");
  const elsewhere = addWorktree("elsewhere", "main~1");
  const page = await launch();
  const window = await windowPage(app!);
  const [repoTab] = await stripTabs(window);
  const focused = async () => (await stripTabs(window)).find((tab) => tab.focused)?.id;

  await row(page, elsewhere).click({ button: "right" });
  await page.locator("#contextMenu .contextMenuItem", { hasText: "Open in New Tab" }).click();
  await expect.poll(async () => (await stripTabs(window)).length).toBe(2);
  await expect.poll(focused).not.toBe(repoTab.id);
  await window.locator(`#tabStrip .tab[data-tab-id="${repoTab.id}"]`).click();
  await expect.poll(focused).toBe(repoTab.id);
  await row(page, current).click();
  const isCurrent = async (folder: string) => {
    const now = await focusedTabPage(app!, (await stripTabs(window)).length).catch(() => null);
    return now
      ?.locator('#worktreesView .sideViewRow[aria-current="true"]')
      .getAttribute("data-path", { timeout: 1_000 })
      .then((shown) => shown === folder)
      .catch(() => false);
  };
  await expect.poll(() => isCurrent(current)).toBe(true);

  const switched = await focusedTabPage(app!, 2);
  await (await cleanUp(switched)).click();
  await expect(tick(switched, current)).toBeChecked();
  await expect(tick(switched, elsewhere)).toBeChecked();
  await expect(dialog(switched)).toContainText("Current worktree");
  await expect(dialog(switched)).toContainText("Open in another Tab");
  await dialog(switched).locator('[data-action="remove"]').click();

  // One Tab left, on the main worktree, and the summary in its page.
  await expect.poll(async () => (await stripTabs(window)).length).toBe(1);
  const back = await focusedTabPage(app!);
  await expect(dialog(back)).toHaveAttribute("data-phase", "done");
  await expect(result(back, current)).toHaveAttribute("data-outcome", "removed");
  await expect(result(back, elsewhere)).toHaveAttribute("data-outcome", "removed");
  await expect(row(back, mainAt())).toHaveAttribute("aria-current", "true");
  expect([existsSync(current), existsSync(elsewhere)]).toEqual([false, false]);
  // Not asked for: the branches stay.
  expect(git("branch", "--format=%(refname:short)")).toContain("current");
  await closeWithoutErrors();
});

test("a worktree paused in a rebase is not ticked, says what goes with it, and is removed once ticked", async () => {
  const merged = addWorktree("merged", "main~1");
  const rebasing = addWorktree("rebasing", "main~1");
  writeFileSync(path.join(rebasing, "file.txt"), "not committed\n");
  // Paused before its first commit: HEAD is main's, the change in the
  // autostash, so the worktree is merged and clean.
  datedGit(rebasing, env, 1_700_002_000)(
    "-c",
    "sequence.editor=echo break >",
    "rebase",
    "--interactive",
    "--autostash",
    "main"
  );
  const page = await launch();
  await (await cleanUp(page)).click();
  await expect(tick(page, merged)).toBeChecked();
  await expect(tick(page, rebasing)).not.toBeChecked();
  await expect(dialog(page)).toContainText("Rebase in progress");
  await expect(dialog(page)).toContainText("Removing it abandons the operation in progress.");
  await expect(dialog(page)).toContainText("they are not in the stash list");

  await tick(page, rebasing).check();
  await dialog(page).locator('[data-action="remove"]').click();
  await expect(dialog(page)).toHaveAttribute("data-phase", "done");
  await expect(result(page, rebasing)).toHaveAttribute("data-outcome", "removed");
  expect(existsSync(rebasing)).toBe(false);
  await closeWithoutErrors();
});

test("a worktree with a submodule initialised is not ticked, says the submodule goes too, and is removed once ticked", async () => {
  const library = path.join(scratch, "library");
  execFileSync("git", ["init", "--template=", library], { env, stdio: "ignore" });
  datedGit(library, env, 1_700_002_000)("commit", "--allow-empty", "-m", "In the submodule");
  const withFiles = ["-c", "protocol.file.allow=always", "submodule"];
  git(...withFiles, "add", library, "sub");
  datedGit(repo.path, env, 1_700_002_000)("commit", "-m", "Add a submodule");
  const plain = addWorktree("plain", "main");
  const modules = addWorktree("modules", "main");
  git("-C", modules, ...withFiles, "update", "--init");

  const page = await launch();
  await (await cleanUp(page)).click();
  await expect(tick(page, plain)).toBeChecked();
  await expect(tick(page, modules)).not.toBeChecked();
  await expect(dialog(page)).toContainText(
    "Its submodules will be deleted with everything in them"
  );

  await tick(page, modules).check();
  await dialog(page).locator('[data-action="remove"]').click();
  await expect(dialog(page)).toHaveAttribute("data-phase", "done");
  await expect(result(page, plain)).toHaveAttribute("data-outcome", "removed");
  await expect(result(page, modules)).toHaveAttribute("data-outcome", "removed");
  expect([existsSync(plain), existsSync(modules)]).toEqual([false, false]);
  await closeWithoutErrors();
});

test("Clean Up is off with no linked worktree, and says so natively when none can go", async () => {
  const page = await launch();
  // Closed, its buttons with it, while there is no linked worktree to go to.
  await page.locator("#worktreesView .sideViewTitle").click();
  await expect(await cleanUp(page)).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  const locked = addWorktree("locked", "main");
  git("worktree", "lock", locked);
  await expect(row(page, locked)).toBeVisible();
  await answerMessageBoxes(app!);
  await (await cleanUp(page)).click();
  await expect
    .poll(async () => JSON.stringify(await messageBoxes(app!)))
    .toContain("There are no worktrees to clean up.");
  await expect(dialog(page)).toHaveCount(0);
  await closeWithoutErrors();
});
