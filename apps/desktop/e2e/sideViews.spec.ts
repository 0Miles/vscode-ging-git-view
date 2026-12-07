import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type ElectronApplication, expect, type Page, test } from "@playwright/test";

import { diffShown } from "./diffViewerPage";
import {
  addAheadRemote,
  datedGit,
  type FixtureRepo,
  isolatedGitEnv,
  makeFixtureRepo
} from "./fixtureRepo";
import { APP_DIR, launchApp } from "./launch";
import { clickMenu } from "./mainProcess";
import { focusedTabPage, stripTabs, windowPage } from "./tabPages";

// The Branches and Remotes side views (#399), beside the graph in each Tab's
// page. Driven through the page as a user drives them; what they did is read
// off the graph, off git, and off the log (ADR-0032). The integration paths
// these hold: the tree the main process reads through core reaches the page;
// a click there filters the graph through the shared filter store; the graph's
// own Show All clears it through the dispatch's `showAllBranches` hook; a
// branch action runs in the graph and changes the repository; a remote's
// action runs core's command service, asked in the host prompt overlay; the
// Stash view (#400) lists what git lists, keeps up through its own watch of
// the stash log, and runs core's stash action, asked in the overlay too.

let scratch: string;
let env: NodeJS.ProcessEnv;
let app: ElectronApplication | null = null;
let repo: FixtureRepo;
/** Folders a test made outside `scratch` and the repository: a worktree
 *  added beside it (#509). */
let alsoMade: string[] = [];

/** Close the app and read its whole log, once it is written out. */
async function closeAndReadLog(): Promise<string> {
  await app?.close();
  app = null;
  return readFileSync(path.join(scratch, "userData", "logs", "main.log"), "utf8");
}

/** The app on the fixture repository, in English, in a user data folder of
 *  its own and with git kept off the developer's configuration (ADR-0032);
 *  ready once the graph shows `rows` rows — the fixture's commits, and a row
 *  for each stash the test made. */
async function launchOnRepo(rows = repo.commits.length): Promise<Page> {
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
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(rows);
  return page;
}

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo.path, env, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

/** The Branches view's row of `ref`. */
const branchRow = (page: Page, ref: string) => page.locator(`#branchesView [data-ref="${ref}"]`);

/** Turn on the Branches view's Show Inactive Branches. The fixture's commits
 *  are dated 2023, so every branch is inactive and hidden — all but `main`,
 *  which is checked out and so exempt. */
async function showInactive(page: Page) {
  await page.locator('#branchesView .sideViewActions [data-action="more"]').click();
  await page
    .locator("#contextMenu .contextMenuItem", { hasText: "Show Inactive Branches" })
    .click();
}

test.beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "ging-e2e-"));
  env = isolatedGitEnv(path.join(scratch, "home"));
  repo = makeFixtureRepo(env);
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  rmSync(scratch, { recursive: true, force: true });
  rmSync(repo.path, { recursive: true, force: true });
  rmSync(`${repo.path}-remote.git`, { recursive: true, force: true });
  for (const folder of alsoMade) rmSync(folder, { recursive: true, force: true });
  alsoMade = [];
});

test("the Branches view filters the graph by the branch clicked, and the graph's Show All clears it", async () => {
  const page = await launchOnRepo();
  const rows = page.locator("#commitTable tr.commit");

  // The local branches, under no group: the repository has no remote. The
  // inactive one shows once asked for, its age beside it.
  const labels = page.locator("#branchesView .sideViewRow .sideViewLabel");
  await expect(labels).toHaveText(["main"]);
  await showInactive(page);
  await expect(labels).toHaveText(["main", "feature"]);
  await expect(branchRow(page, "feature")).toContainText(/\dy$/);
  await expect(branchRow(page, "main")).toContainText("current");

  await branchRow(page, "feature").click();
  // `feature` and what it was branched from; not `main`'s third commit.
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("Feature commit");
  await expect(branchRow(page, "feature")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#branchFilterChip")).toBeVisible();

  // The graph's own Show All: the dispatch's hook is the side view's now.
  await page.locator("#branchFilterClear").click();
  await expect(rows).toHaveCount(repo.commits.length);
  await expect(page.locator("#branchesView .sideViewRow.selected")).toHaveCount(0);

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("Search Branches filters the graph by the branches checked in the page's prompt, and the view highlights them (#459)", async () => {
  // A third branch, off the first commit: two of three is a filter that hides
  // something.
  const branchGit = datedGit(repo.path, env, 1_700_000_500);
  branchGit("checkout", "-b", "extra", repo.commits[3].hash);
  writeFileSync(path.join(repo.path, "file.txt"), "Extra commit\n");
  branchGit("commit", "-am", "Extra commit");
  branchGit("checkout", "main");
  const page = await launchOnRepo(repo.commits.length + 1);
  const rows = page.locator("#commitTable tr.commit");
  await showInactive(page);
  await expect(page.locator("#branchesView .sideViewRow .sideViewLabel")).toHaveText([
    "main",
    "extra",
    "feature"
  ]);

  await page.locator('#branchesView .sideViewActions [data-action="search"]').click();
  const overlay = page.locator("#hostPrompt");
  await expect(overlay).toBeVisible();
  // The tree's branches, in its order; the checked-out one marked.
  await expect(overlay.locator(".hostPromptItemLabel")).toHaveText(["main", "extra", "feature"]);
  await expect(overlay.locator(".hostPromptItem").first()).toContainText("current");
  await overlay.getByRole("checkbox", { name: "main" }).check();
  await overlay.getByRole("checkbox", { name: "feature" }).check();
  await overlay.getByRole("button", { name: "OK" }).click();
  await expect(overlay).toBeHidden();

  // What `main` and `feature` reach, and not `extra`'s own commit.
  await expect(rows).toHaveCount(repo.commits.length);
  await expect(page.locator("#commitTable")).not.toContainText("Extra commit");
  await expect(branchRow(page, "main")).toHaveAttribute("aria-selected", "true");
  await expect(branchRow(page, "feature")).toHaveAttribute("aria-selected", "true");
  await expect(branchRow(page, "extra")).toHaveAttribute("aria-selected", "false");

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("a branch another worktree has checked out wears the worktree icon in the graph and the Branches view, its path in the tooltip (#508)", async () => {
  git("worktree", "add", path.join(scratch, "feature-wt"), "feature");
  const page = await launchOnRepo();
  await showInactive(page);
  // The codicon `worktree` glyph (@vscode/codicons src/icons/worktree.svg),
  // and the Octicons `git-branch` one.
  const worktreeGlyph = /^M12\.854 14\.8542L14\.854 12\.8542/;
  const branchGlyph = /^M9\.5 3\.25a2\.25 2\.25 0 1 1 3 2\.122V6/;
  const tooltip = /^Checked out in another worktree: .*feature-wt$/;

  const chip = (name: string) => page.locator(`#commitTable .gitRef.head[data-name="${name}"]`);
  await expect(chip("feature").locator(":scope > svg path")).toHaveAttribute("d", worktreeGlyph);
  await expect(chip("feature")).toHaveAttribute("title", tooltip);
  await expect(chip("feature")).not.toContainClass("active");
  // The head's marking is as it was: active, the branch icon, no such tooltip.
  await expect(chip("main")).toContainClass("active");
  await expect(chip("main").locator(":scope > svg path")).toHaveAttribute("d", branchGlyph);
  await expect(chip("main")).not.toHaveAttribute("title");

  await expect(branchRow(page, "feature").locator(".sideViewIcon svg path")).toHaveAttribute(
    "d",
    worktreeGlyph
  );
  await expect(branchRow(page, "feature")).toHaveAttribute(
    "title",
    /^feature\nChecked out in another worktree: .*feature-wt$/
  );
  await expect(branchRow(page, "main").locator(".sideViewIcon svg path")).not.toHaveAttribute(
    "d",
    worktreeGlyph
  );
  await expect(branchRow(page, "main")).toHaveAttribute("title", "main");

  // Both themes, as the system's switch reaches the app, kept with the run.
  //
  // Taken by the page's webContents (`capturePage`), not Playwright's
  // `page.screenshot`: the E2E window is shown at opacity 0 (quietWindows.js),
  // and on Linux, Chromium answers a DevTools `Page.captureScreenshot` for such
  // a window only once a later capture asks for a frame again, so the first
  // one waits out its timeout. `capturePage` copies the page's own surface,
  // which the window's opacity does not touch. Each image is read back too: a
  // pixel of the graph's empty area is the theme's editor background, so the
  // file shows that theme and not the frame before the switch. Within a few
  // levels of it, not exactly: macOS converts the capture to the display's
  // colour profile (#1f1f1f reads back #202020 there).
  const editorBackground = { dark: [0x1f, 0x1f, 0x1f], light: [0xff, 0xff, 0xff] } as const;
  const isBackground = (kind: "dark" | "light", rgb: number[]) =>
    rgb.every((c, i) => Math.abs(c - editorBackground[kind][i]) <= 8);
  const capture = () =>
    app!.evaluate(async ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find((wc) => wc.getURL() === url)!;
      const image = await contents.capturePage();
      const { width, height } = image.getSize();
      // BGRA, top-left pixel of a one-pixel crop near the bottom-right corner.
      const [b, g, r] = image.crop({ x: width - 8, y: height - 8, width: 1, height: 1 }).toBitmap();
      return {
        png: image.toPNG().toString("base64"),
        corner: [r, g, b]
      };
    }, page.url());
  const shoot = async (kind: "dark" | "light") => {
    await app!.evaluate(({ nativeTheme }, source) => {
      nativeTheme.themeSource = source;
    }, kind);
    await expect(page.locator("body")).toContainClass(`vscode-${kind}`);
    let shot = await capture();
    await expect
      .poll(async () => isBackground(kind, (shot = await capture()).corner), {
        message: `the ${kind} capture shows the ${kind} editor background`
      })
      .toBe(true);
    writeFileSync(
      test.info().outputPath(`worktree-branch-${kind}.png`),
      Buffer.from(shot.png, "base64")
    );
  };
  await shoot("dark");
  await shoot("light");

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("the View menu's Side Views hides the column, and the app opens it as it was left, hidden or as wide (#459)", async () => {
  let page = await launchOnRepo();
  const column = page.locator("#sideViews");
  await expect(column).toBeVisible();
  const checked = () =>
    app!.evaluate(
      ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("ging.sideViews")?.checked ?? null
    );
  expect(await checked()).toBe(true);
  const paddingLeft = () =>
    page.evaluate(() => globalThis.getComputedStyle(globalThis.document.body).paddingLeft);

  // Four steps of the keyboard wider, then hidden.
  await page.locator("#sideViewResizer").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => paddingLeft()).toBe("300px");
  expect(await clickMenu(app!, "ging.sideViews")).toBe(true);
  await expect(column).toBeHidden();
  expect(await paddingLeft()).toBe("0px");
  expect((await page.locator("#controls").boundingBox())!.x).toBe(0);
  expect(await checked()).toBe(false);

  // The next launch: hidden from the start.
  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
  page = await launchOnRepo();
  await expect(page.locator("#sideViews")).toBeHidden();
  expect(await checked()).toBe(false);

  // Shown again, as wide as it was left.
  await clickMenu(app!, "ging.sideViews");
  await expect(page.locator("#sideViews")).toBeVisible();
  expect((await page.locator("#sideViews").boundingBox())!.width).toBe(300);
  expect(await paddingLeft()).toBe("300px");
  expect(await checked()).toBe(true);
});

test("a branch action from the Branches view runs in the graph, and none of the head-guarded ones on the checked-out branch", async () => {
  const page = await launchOnRepo();
  await showInactive(page);

  await branchRow(page, "main").click({ button: "right" });
  const items = page.locator("#contextMenu .contextMenuItem");
  await expect(items.first()).toBeVisible();
  // `main` is checked out: no Checkout, Delete, Merge, Rebase or Fast Forward.
  // Checkout in New Worktree… is the desktop host's own, outside the
  // catalogue: shown there, greyed out (#509).
  await expect(
    items.filter({ hasText: /^(Checkout(?! in New Worktree)|Delete|Merge|Rebase|Fast)/ })
  ).toHaveCount(0);
  await expect(items.filter({ hasText: "Checkout in New Worktree…" })).toHaveAttribute(
    "aria-disabled",
    "true"
  );
  await page.keyboard.press("Escape");

  await branchRow(page, "feature").click({ button: "right" });
  await items.filter({ hasText: /^Checkout Branch$/ }).click();

  await expect.poll(() => git("rev-parse", "--abbrev-ref", "HEAD")).toBe("feature");
  // The view follows: the repository changed under the graph's own action.
  await expect(branchRow(page, "feature")).toContainText("current");

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("the Remotes view lists the remotes, and renames one through core's command, asked in the page", async () => {
  const remote = addAheadRemote(repo, env);
  const page = await launchOnRepo();

  // Closed at first, as VS Code's is.
  await page.locator("#remotesView .sideViewTitle").click();
  const origin = page.locator('#remotesView [data-remote="origin"]');
  await expect(origin).toContainText(remote.path);
  // With a remote, the branches come in two groups.
  await expect(page.locator("#branchesView .sideViewRow.group .sideViewLabel")).toHaveText([
    "Remote",
    "Local"
  ]);

  await origin.click({ button: "right" });
  await page.locator("#contextMenu .contextMenuItem", { hasText: "Rename Remote" }).click();
  const overlay = page.locator("#hostPrompt");
  await expect(overlay).toBeVisible();
  await page.locator("#hostPromptInput").fill("upstream");
  await page.keyboard.press("Enter");
  await expect(overlay).toBeHidden();

  await expect.poll(() => git("remote")).toBe("upstream");
  await expect(page.locator('#remotesView [data-remote="upstream"]')).toBeVisible();

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("the Stash view lists every stash as git does, follows one pushed outside the app, and pops one through core, asked in the page", async () => {
  // As Alice, at fixed times after the fixture's commits: a stash is a commit.
  const stashGit = datedGit(repo.path, env, 1_800_000_000);
  writeFileSync(path.join(repo.path, "file.txt"), "work in progress\n");
  stashGit("stash", "push", "-m", "wip");
  // One row more in the graph: the stash's own.
  const page = await launchOnRepo(repo.commits.length + 1);

  const stashRows = page.locator("#stashView .sideViewRow.stash");
  await expect(stashRows).toHaveCount(1);
  await expect(stashRows.first()).toContainText("On main: wip");
  await expect(stashRows.first()).toContainText("stash@{0}");

  // Pushed outside the app: the view watches the stash log itself (#333).
  writeFileSync(path.join(repo.path, "other.txt"), "later\n");
  stashGit("stash", "push", "-u", "-m", "later");
  await expect(stashRows).toHaveCount(2);
  await expect(stashRows.nth(0)).toContainText("On main: later");
  await expect(stashRows.nth(1)).toContainText("stash@{1}");
  // The graph's own watcher catches up too, and its reload closes any menu
  // open in the page (`hideReloadOwnedOverlays`): a menu raised before that
  // would be closed under the click.
  await expect(page.locator("#commitTable tr.commit")).toHaveCount(repo.commits.length + 2);

  // Expanded, a stash lists the files it changed, read in the main process.
  await stashRows.nth(0).click();
  const files = page.locator("#stashView .sideViewRow.stashFile");
  await expect(files).toHaveCount(1);
  await expect(files.first()).toContainText("other.txt");
  await expect(files.first().locator(".sideViewFileBadge")).toHaveText("U");

  // Pop the older one: core's action, asked in the host prompt overlay with
  // VS Code's two answers.
  await stashRows.nth(1).click({ button: "right" });
  await page.locator("#contextMenu .contextMenuItem", { hasText: "Pop Stash" }).click();
  const overlay = page.locator("#hostPrompt");
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText("Pop stash stash@{1}?");
  await expect(overlay.getByRole("button", { name: "Pop & Reinstate Index" })).toBeVisible();
  await overlay.getByRole("button", { name: "Pop", exact: true }).click();
  await expect(overlay).toBeHidden();

  await expect.poll(() => git("stash", "list", "--format=%s")).toBe("On main: later");
  expect(readFileSync(path.join(repo.path, "file.txt"), "utf8")).toBe("work in progress\n");
  await expect(stashRows).toHaveCount(1);
  await expect(stashRows.first()).toContainText("stash@{0}");

  // A file of the stash left opens its diff in the app's diff viewer (#404),
  // through the same `Opener.openCommitDiff` the graph's files use.
  await expect(files).toHaveCount(1);
  await files.first().click();
  await diffShown(page);
  await expect(page.locator("#diffViewer .diffViewerTitle")).toContainText("other.txt");

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("Checkout in New Worktree… adds a worktree on the branch beside the repository, and the Tab switches to it, its graph on the branch (#509)", async () => {
  const page = await launchOnRepo();
  await showInactive(page);
  // Offered where git lists the repository, named for it and the branch.
  const added = `${realpathSync.native(repo.path)}-feature`.replace(/\\/g, "/");
  alsoMade.push(added);

  // Greyed out on the branch checked out here, saying why.
  await branchRow(page, "main").click({ button: "right" });
  const item = page.locator("#contextMenu .contextMenuItem", {
    hasText: "Checkout in New Worktree…"
  });
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toHaveAttribute("title", "This branch is checked out here already.");
  await page.keyboard.press("Escape");

  await branchRow(page, "feature").click({ button: "right" });
  await item.click();
  const overlay = page.locator("#hostPrompt");
  await expect(overlay).toBeVisible();
  await expect(page.locator("#hostPromptInput")).toHaveValue(added);
  await page.keyboard.press("Enter");

  await expect
    .poll(() => git("worktree", "list", "--porcelain"))
    .toContain(`worktree ${added}\nHEAD`);
  // The same Tab, now on the new worktree: its Worktrees view marks it
  // current, and its graph has the branch checked out.
  await expect
    .poll(async () => {
      const now = await focusedTabPage(app!);
      return now
        .locator('#worktreesView .sideViewRow[aria-current="true"]')
        .getAttribute("data-path", { timeout: 1_000 })
        .catch(() => null);
    })
    .toBe(added);
  const switched = await focusedTabPage(app!);
  await expect(
    switched.locator('#commitTable .gitRef.head.active[data-name="feature"]')
  ).toBeVisible();

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("the Worktrees view locks a worktree with its reason, prunes the one whose folder is gone while a locked one stays, and unlocks (#511)", async () => {
  const at = (name: string) => `${realpathSync.native(repo.path)}-${name}`.replace(/\\/g, "/");
  const main = realpathSync.native(repo.path).replace(/\\/g, "/");
  const kept = at("kept");
  const gone = at("gone");
  const away = at("away");
  alsoMade.push(kept, gone, away);
  git("worktree", "add", "-b", "kept", kept);
  git("worktree", "add", "-b", "gone", gone);
  git("worktree", "add", "-b", "away", away);
  rmSync(gone, { recursive: true, force: true });
  const page = await launchOnRepo();
  const row = (folder: string) =>
    page.locator(`#worktreesView .sideViewRow[data-path="${folder}"]`);
  const menuItem = (label: string) =>
    page.locator("#contextMenu .contextMenuItem", { hasText: new RegExp(`^${label}$`) });
  const prune = page.locator('#worktreesView .sideViewActions [data-action="pruneWorktrees"]');
  await expect(row(gone)).toBeVisible();

  // The main worktree is neither locked nor unlocked.
  await row(main).click({ button: "right" });
  await expect(menuItem("Lock…")).toHaveAttribute("aria-disabled", "true");
  await expect(menuItem("Unlock")).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  // Locked, with a reason: listed so.
  await row(kept).click({ button: "right" });
  await menuItem("Lock…").click();
  await expect(page.locator("#hostPrompt")).toBeVisible();
  await page.locator("#hostPromptInput").fill("on a USB disk");
  await page.keyboard.press("Enter");
  await expect(row(kept).locator(".sideViewDescription")).toContainText("Locked: on a USB disk");
  expect(git("worktree", "list", "--porcelain")).toContain("locked on a USB disk");

  // Its folder gone too, it is not pruned: only the unlocked one is.
  rmSync(away, { recursive: true, force: true });
  git("worktree", "lock", away);
  await page.locator('#worktreesView .sideViewActions [data-action="refresh"]').click();
  await expect(row(away).locator(".sideViewDescription")).toContainText("Locked");
  await expect(prune).toBeEnabled();
  await prune.click();
  const overlay = page.locator("#hostPrompt");
  await expect(overlay.locator(".hostPromptDetail")).toContainText(gone);
  await expect(overlay.locator(".hostPromptDetail")).not.toContainText(away);
  await expect(overlay.locator(".hostPromptDetail")).toContainText(
    "Locked worktrees are not pruned."
  );
  await overlay.locator("button", { hasText: /^Prune$/ }).click();
  await expect(row(gone)).toHaveCount(0);
  await expect(row(away)).toBeVisible();
  // None prunable now.
  await expect(prune).toBeDisabled();

  await row(kept).click({ button: "right" });
  await menuItem("Unlock").click();
  await expect(row(kept).locator(".sideViewDescription")).not.toContainText("Locked");

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("a Tab on a linked worktree follows its commits, the branches it shares and the worktrees beside it, all made outside the app (#514)", async () => {
  // An identity of its own for the commits below, which both worktrees share:
  // git is kept off the developer's configuration, and a CI runner has none
  // to fall back on.
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  const linked = path.join(scratch, "linked-wt");
  git("worktree", "add", "-b", "side", linked);
  const listed = realpathSync.native(linked).replace(/\\/g, "/");
  const page = await launchOnRepo();
  await page.locator(`#worktreesView .sideViewRow[data-path="${listed}"]`).click();
  await expect.poll(currentWorktree).toBe(listed);
  const switched = await focusedTabPage(app!);
  const rows = switched.locator("#commitTable tr.commit");
  await expect(rows.first()).toBeVisible();
  // Its watch on the git dirs in the main repository is up once git said
  // where they are, soon after the graph asked for its first rows.
  await switched.waitForTimeout(1_000);
  const linkedGit = (...args: string[]) =>
    execFileSync("git", args, { cwd: linked, env, stdio: ["ignore", "pipe", "pipe"] });

  // A commit in the linked worktree, in a terminal: its HEAD's reflog and its
  // branch in the main repository change, none of its own files.
  linkedGit("commit", "--allow-empty", "-m", "made in the linked worktree");
  await expect(rows.filter({ hasText: "made in the linked worktree" })).toHaveCount(1);

  // A branch it shares, moved from the main worktree.
  git("commit", "--allow-empty", "-m", "made in the main worktree");
  await expect(rows.filter({ hasText: "made in the main worktree" })).toHaveCount(1);

  // A worktree added beside it, and removed.
  const third = path.join(scratch, "third-wt");
  git("worktree", "add", "-b", "third", third);
  const thirdListed = realpathSync.native(third).replace(/\\/g, "/");
  const thirdRow = switched.locator(`#worktreesView .sideViewRow[data-path="${thirdListed}"]`);
  await expect(thirdRow).toHaveCount(1);
  git("worktree", "remove", third);
  await expect(thirdRow).toHaveCount(0);

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

/** The worktree the focused Tab is on, as its Worktrees view marks it
 *  current; null while no Tab's page shows one. */
async function currentWorktree(): Promise<string | null> {
  const now = await focusedTabPage(app!).catch(() => null);
  if (now === null) return null;
  return now
    .locator('#worktreesView .sideViewRow[aria-current="true"]')
    .getAttribute("data-path", { timeout: 1_000 })
    .catch(() => null);
}

/** Check out `feature` from the Branches view of `page`, where another
 *  worktree has it: git refuses, and the graph's dialog says which worktree
 *  has it (#507), offering the switch to it (#512). */
async function checkoutHeldFeature(page: Page, holder: string) {
  await branchRow(page, "feature").click({ button: "right" });
  await page.locator("#contextMenu .contextMenuItem", { hasText: /^Checkout Branch$/ }).click();
  const dialog = page.locator("#dialog");
  await expect(dialog).toContainText(`The branch is checked out in another worktree: ${holder}`);
  await expect(page.locator("#dialogAction")).toHaveText("Switch to That Worktree");
}

test("a checkout refused for a branch another worktree has offers to switch to that worktree, and the Tab switches to it (#512)", async () => {
  const holder = path.join(scratch, "feature-wt");
  git("worktree", "add", holder, "feature");
  // As git lists it, which is what the dialog names and the view marks.
  const listed = realpathSync.native(holder).replace(/\\/g, "/");
  const page = await launchOnRepo();
  await showInactive(page);
  const main = await currentWorktree();

  await checkoutHeldFeature(page, listed);
  await page.locator("#dialogAction").click();

  // The same Tab, the only one, now on the worktree that has the branch.
  await expect.poll(currentWorktree).toBe(listed);
  expect(main).not.toBe(listed);
  expect((await stripTabs(await windowPage(app!))).length).toBe(1);
  expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});

test("the switch to the worktree that has the branch focuses the Tab of its own it is open in, the Tab staying where it was (#512)", async () => {
  const holder = path.join(scratch, "feature-wt");
  git("worktree", "add", holder, "feature");
  const listed = realpathSync.native(holder).replace(/\\/g, "/");
  const page = await launchOnRepo();
  await showInactive(page);
  const main = await currentWorktree();
  const window = await windowPage(app!);
  const [repoTab] = await stripTabs(window);

  // Open in a Tab of its own (#516), then back to the repository's Tab.
  await page.locator(`#worktreesView .sideViewRow[data-path="${listed}"]`).click({
    button: "right"
  });
  await page.locator("#contextMenu .contextMenuItem", { hasText: "Open in New Tab" }).click();
  await expect.poll(async () => (await stripTabs(window)).length).toBe(2);
  await expect
    .poll(async () => (await stripTabs(window)).find(({ focused }) => focused)?.id)
    .not.toBe(repoTab.id);
  const standalone = (await stripTabs(window)).find(({ focused }) => focused)!;
  await window.locator(`#tabStrip .tab[data-tab-id="${repoTab.id}"]`).click();
  await expect
    .poll(async () => (await stripTabs(window)).find(({ focused }) => focused)?.id)
    .toBe(repoTab.id);

  await checkoutHeldFeature(page, listed);
  await page.locator("#dialogAction").click();

  // The Tab of its own in front; the repository's Tab still on its own.
  await expect
    .poll(async () => (await stripTabs(window)).find(({ focused }) => focused)?.id)
    .toBe(standalone.id);
  expect((await stripTabs(window)).length).toBe(2);
  await expect(page.locator('#worktreesView .sideViewRow[aria-current="true"]')).toHaveAttribute(
    "data-path",
    main!
  );

  const logged = await closeAndReadLog();
  expect(logged).not.toMatch(/ERROR:|"reportError"/);
});
