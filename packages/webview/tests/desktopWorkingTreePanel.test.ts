import { afterEach, describe, expect, it, vi } from "vitest";

import type { AmendBasis, WorkingTreeStatus } from "@ging/shared/backend/types";
import type {
  WorkingTreeStatusMessage,
  WorkingTreeStrings
} from "@ging/webview/desktop/workingTree/protocol";
import type { WorkingTreePanelOptions } from "@ging/webview/desktop/workingTree/workingTreePanel";

import { createVscodeMock, hear } from "./setup";

// The working tree panel on a desktop graph page (#403), the side views'
// Changes view: read while in sight, opened by the host, drawing the status
// each answer brings, asking the host to stage, unstage and
// commit, and reading itself anew when the graph is told to refresh. The
// desktop Electron E2E (apps/desktop/e2e/workingTree.spec.ts) drives it with
// real git behind it.

const STRINGS: WorkingTreeStrings = {
  title: "Changes",
  refresh: "Refresh",
  message: "Commit message",
  commit: "Commit",
  staged: "Staged Changes",
  unstaged: "Changes",
  conflicted: "Merge Conflicts",
  stage: "Stage",
  stageAll: "Stage All",
  unstage: "Unstage",
  unstageAll: "Unstage All",
  clean: "No changes.",
  more: "{0} more files",
  moreActions: "More Actions…",
  submodule: "A submodule.",
  changes: {
    added: "Added",
    modified: "Modified",
    deleted: "Deleted",
    renamed: "Renamed",
    copied: "Copied",
    typeChanged: "Type changed",
    untracked: "Untracked",
    conflicted: "Conflicted"
  },
  amend: "Amend last commit",
  amendCommit: "Amend Commit",
  signOff: "Sign off",
  signOffDetail: "Add a Signed-off-by line.",
  cannotAmend: {
    unborn: "No commit yet.",
    merge: "A merge is in progress.",
    rebase: "A rebase is in progress.",
    cherrypick: "A cherry-pick is in progress.",
    revert: "A revert is in progress."
  },
  amendPushed: "Already on {0}. Amend <it> anyway?",
  amendPushedConfirm: "Amend",
  identityUnknown: "Git does not know who you are.",
  openConflict: "Open to Resolve",
  openInMergeEditor: "Open in Merge Editor",
  openInMergeTool: "Open in Merge Tool",
  markResolved: "Mark Resolved",
  inProgress: "{0} in progress",
  operations: { merge: "Merge", rebase: "Rebase", cherrypick: "Cherry-pick", revert: "Revert" },
  childRebase: { progress: "Moving {0}, {1} left", remaining: "{0} left" },
  continue: "Continue",
  abort: "Abort",
  openFile: "Open File",
  discard: "Discard Changes",
  discardAll: "Discard All Changes",
  discardOne: "Discard the changes in {0}?",
  deleteOne: "Delete {0}?",
  discardMany: "Discard the changes in {0} files?",
  discardManyUntracked: "{0} of them are untracked.",
  discardConfirm: "Discard",
  deleteConfirm: "Delete",
  viewAsTree: "View as Tree",
  viewAsList: "View as List"
};

/** An amend refused for HEAD, commit `head`, being on origin/main. */
const pushedAs = (head: string) => ({
  refused: { kind: "pushed" as const, head, remoteBranches: ["origin/main"] }
});

/** HEAD as an amend would start from it. */
const HEAD_MESSAGE = "Last commit\n\nIts body.";
const AMENDABLE: AmendBasis = { possible: true, message: HEAD_MESSAGE };

const STATUS: WorkingTreeStatus = {
  branch: "main",
  staged: [{ path: "src/moved name.ts", oldPath: "src/old.ts", change: "renamed" }],
  unstaged: [
    { path: "README.md", change: "modified" },
    { path: "docs/<new>.md", change: "untracked" },
    { path: "vendor/lib", change: "modified", submodule: true }
  ],
  conflicted: [{ path: "both.txt", change: "conflicted" }]
};

/** What the panel asked in the page's dialog, and how to answer it. */
type Asked = { html: string; actionName: string; confirmed: () => void };

/** What the last panel started listens to on the window and the document:
 *  taken away as the next starts. Left there, every panel a test before
 *  started would draw each message again into its own detached view — 503
 *  rows each, by the long list's test. */
let lastPanelListeners: (() => void)[] = [];

/** Runs `start`, keeping what it listens to on the window and the document
 *  to take away later. */
function keepingListeners(start: () => void) {
  lastPanelListeners.forEach((remove) => remove());
  lastPanelListeners = [];
  const spies = ([window, document] as EventTarget[]).map((target) => {
    const add = target.addEventListener.bind(target);
    return vi.spyOn(target, "addEventListener").mockImplementation((type, listener, opts) => {
      add(type, listener, opts);
      lastPanelListeners.push(() => target.removeEventListener(type, listener, opts));
    });
  });
  try {
    start();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}

async function load(
  open = false,
  options: {
    confirm?: boolean;
    showDiff?: WorkingTreePanelOptions["showDiff"];
    contextMenu?: WorkingTreePanelOptions["contextMenu"];
  } = { confirm: true },
  columnShown = true,
  /** What the page's storage holds as it starts. */
  stored: Record<string, string> = {}
) {
  vi.resetModules();
  localStorage.clear();
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  document.body.className = "";
  const mock = createVscodeMock();
  const asked: Asked[] = [];
  const { sectionHtml } = await import("@ging/webview/desktop/sideViews/sideViews");
  const { startWorkingTreePanel } =
    await import("@ging/webview/desktop/workingTree/workingTreePanel");
  // The side views' column with its Changes section, as `startSideViews`
  // makes it.
  const column = document.createElement("aside");
  column.id = "sideViews";
  column.hidden = !columnShown;
  column.innerHTML = sectionHtml("changesView", open);
  document.body.appendChild(column);
  keepingListeners(() =>
    startWorkingTreePanel(column.querySelector<HTMLElement>("#changesView")!, {
      ...(options.confirm === true && {
        confirm: (html: string, actionName: string, confirmed: () => void) =>
          asked.push({ html, actionName, confirmed })
      }),
      ...(options.showDiff !== undefined && { showDiff: options.showDiff }),
      ...(options.contextMenu !== undefined && { contextMenu: options.contextMenu })
    })
  );
  return Object.assign(mock, { asked, column });
}

const answer = (
  request: WorkingTreeStatusMessage["request"],
  status: WorkingTreeStatus | null = STATUS,
  error: string | null = null,
  more: Partial<Pick<WorkingTreeStatusMessage, "amend" | "refused">> = {}
): WorkingTreeStatusMessage => ({
  command: "workingTreeStatus",
  request,
  status,
  amend: AMENDABLE,
  error,
  strings: STRINGS,
  ...more
});

const panel = () => document.getElementById("changesView")!;
const isOpen = () => panel().classList.contains("open");
const rows = (area: string) =>
  Array.from(panel().querySelectorAll<HTMLElement>(`.wtFile[data-area="${area}"]`));
const button = (selector: string) => panel().querySelector<HTMLButtonElement>(selector)!;
const box = () => panel().querySelector("textarea")!;
const type = (text: string) => {
  box().value = text;
  box().dispatchEvent(new Event("input", { bubbles: true }));
};

describe("the working tree panel", () => {
  it("reads nothing while collapsed, until the host opens it, then reads the working tree", async () => {
    const mock = await load();
    expect(isOpen()).toBe(false);
    hear({ command: "refresh" });
    expect(mock.sentMessages).toEqual([]);

    hear({ command: "workingTreeShow" });

    expect(isOpen()).toBe(true);
    expect(panel().querySelector(".sideViewTitle")!.getAttribute("aria-expanded")).toBe("true");
    expect(mock.sentMessages).toEqual([
      // Opened: the app's from now on (the panel's open state, below).
      { command: "sideViewSectionOpen", section: "changes", open: true },
      { command: "workingTreeLoad" }
    ]);
  });

  it("reads the working tree at once when it starts in sight, and has no tree's role", async () => {
    const mock = await load(true);

    expect(mock.sentMessages).toEqual([{ command: "workingTreeLoad" }]);
    expect(panel().querySelector(".sideViewBody")!.hasAttribute("role")).toBe(false);
  });

  it("reads anew when the host opens it while it is in sight already", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;

    hear({ command: "workingTreeShow" });

    expect(isOpen()).toBe(true);
    expect(mock.sentMessages).toEqual([{ command: "workingTreeLoad" }]);

    // Not again while that read is out: its answer is the working tree now.
    hear({ command: "workingTreeShow" });
    hear(answer("workingTreeLoad"));
    expect(mock.sentMessages).toEqual([{ command: "workingTreeLoad" }]);
  });

  it("reads nothing while the column is hidden, and reads once it is shown again", async () => {
    const mock = await load(true, { confirm: true }, false);
    hear({ command: "refresh" });
    expect(mock.sentMessages).toEqual([]);

    // The side views lay the column out, then the panel hears the same.
    mock.column.hidden = false;
    hear({ command: "sideViewLayout", layout: { width: 260, shown: true } });

    expect(mock.sentMessages).toEqual([{ command: "workingTreeLoad" }]);
  });

  it("gives the message box the keyboard when the host opens it, once it is drawn", async () => {
    await load();
    hear({ command: "workingTreeShow" });
    expect(document.activeElement).toBe(document.body);

    hear(answer("workingTreeLoad"));

    expect(document.activeElement).toBe(box());
  });

  it("titles its heading, the branch beside it, with Commit and Refresh as its buttons", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;
    const heading = (action: string) =>
      panel().querySelector<HTMLButtonElement>(`.sideViewActions [data-action=${action}]`)!;

    expect(panel().querySelector(".sideViewTitleText")!.textContent).toBe("Changes");
    expect(heading("commit").title).toBe("Commit");
    expect(heading("refresh").title).toBe("Refresh");

    // Commit there as under the box: only with a message.
    expect(heading("commit").getAttribute("aria-disabled")).toBe("true");
    type("From the heading");
    expect(heading("commit").hasAttribute("aria-disabled")).toBe(false);
    heading("commit").click();
    expect(mock.sentMessages).toEqual([
      { command: "workingTreeCommit", message: "From the heading" }
    ]);

    hear(answer("workingTreeCommit"));
    mock.sentMessages.length = 0;
    heading("refresh").click();
    expect(mock.sentMessages).toEqual([{ command: "workingTreeLoad" }]);
  });

  it("collapses a group by its chevron, keeping its heading and count", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));
    const toggle = () =>
      panel().querySelector<HTMLButtonElement>(
        '[data-area="unstaged"] [data-action="toggleGroup"]'
      )!;

    toggle().focus();
    toggle().click();

    expect(rows("unstaged")).toEqual([]);
    expect(rows("staged")).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(panel().querySelector('[data-area="unstaged"] .wtCount')!.textContent).toBe("3");
    expect(document.activeElement).toBe(toggle());

    // Collapsed through the redraws that follow, until opened again.
    hear(answer("workingTreeLoad"));
    expect(rows("unstaged")).toEqual([]);
    toggle().click();
    expect(rows("unstaged")).toHaveLength(3);
  });

  it("draws each list from the status, a submodule with no button of its own", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));

    expect(rows("staged").map((row) => row.querySelector(".wtName")!.textContent)).toEqual([
      "moved name.ts"
    ]);
    expect(rows("staged")[0].title).toBe("src/old.ts → src/moved name.ts");
    expect(rows("unstaged").map((row) => row.dataset.path)).toEqual([
      "README.md",
      "docs/<new>.md",
      "vendor/lib"
    ]);
    expect(rows("unstaged")[1].querySelector(".wtLetter")!.textContent).toBe("U");
    expect(rows("unstaged")[2].querySelector("button")).toBeNull();
    expect(rows("unstaged")[2].title).toBe("vendor/lib\nA submodule.");
    // The branch is the graph's to say, not the heading's: no room for it.
    expect(panel().querySelector(".sideViewTitle")!.textContent).toBe("Changes");
  });

  it("asks to stage and unstage whole files, each named: a rename by both its paths, no submodule, no conflict", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;

    rows("unstaged")[0].querySelector<HTMLButtonElement>("[data-action=stage]")!.click();
    hear(answer("workingTreeStage"));
    rows("staged")[0].querySelector<HTMLButtonElement>("[data-action=unstage]")!.click();
    hear(answer("workingTreeUnstage"));
    button("[data-action=stageAll]").click();
    hear(answer("workingTreeStage"));
    button("[data-action=unstageAll]").click();

    expect(mock.sentMessages).toEqual([
      { command: "workingTreeStage", paths: ["README.md"] },
      { command: "workingTreeUnstage", paths: ["src/moved name.ts", "src/old.ts"] },
      { command: "workingTreeStage", paths: ["README.md", "docs/<new>.md"] },
      { command: "workingTreeUnstage", paths: ["src/moved name.ts", "src/old.ts"] }
    ]);
  });

  it("asks nothing more while a request is out", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;

    button("[data-action=stageAll]").click();
    button("[data-action=stageAll]").click();

    expect(mock.sentMessages).toEqual([
      { command: "workingTreeStage", paths: ["README.md", "docs/<new>.md"] }
    ]);
    expect(button("[data-action=stageAll]").getAttribute("aria-disabled")).toBe("true");
  });

  it("commits only with something staged and a message, and clears the message once done", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad", { ...STATUS, staged: [] }));
    type("Subject\n\nBody");
    expect(button(".wtCommitButton").getAttribute("aria-disabled")).toBe("true");

    hear(answer("workingTreeStage"));
    expect(box().value).toBe("Subject\n\nBody");
    type("   ");
    expect(button(".wtCommitButton").getAttribute("aria-disabled")).toBe("true");
    type("Subject\n\nBody");
    expect(button(".wtCommitButton").hasAttribute("aria-disabled")).toBe(false);
    mock.sentMessages.length = 0;

    button(".wtCommitButton").click();
    expect(mock.sentMessages).toEqual([
      { command: "workingTreeCommit", message: "Subject\n\nBody" }
    ]);

    hear(answer("workingTreeCommit", { ...STATUS, staged: [] }));
    expect(box().value).toBe("");
  });

  it("commits on Ctrl+Enter in the message, and keeps the keys from the graph", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    type("Keyboard");
    mock.sentMessages.length = 0;
    const heardByDocument = vi.fn();
    document.addEventListener("keydown", heardByDocument);

    box().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Enter", ctrlKey: true })
    );
    box().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" }));

    document.removeEventListener("keydown", heardByDocument);
    expect(mock.sentMessages).toEqual([{ command: "workingTreeCommit", message: "Keyboard" }]);
    expect(heardByDocument).not.toHaveBeenCalled();
  });

  it("keeps the message and says why when a commit fails", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));
    type("Refused");
    button(".wtCommitButton").click();

    hear(answer("workingTreeCommit", STATUS, "pre-commit hook refused it"));

    expect(box().value).toBe("Refused");
    expect(panel().querySelector("[role=alert]")!.textContent).toBe("pre-commit hook refused it");
  });

  // #466: the host refreshes the graph after every change, failed or not, and
  // that refresh reaches the page before the change's answer. The read it sets
  // off must not wipe the reason the change failed.
  it("keeps a failed change's reason across the refresh that follows it, until the next change", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    const alert = () => panel().querySelector("[role=alert]")!.textContent;
    mock.sentMessages.length = 0;

    button("[data-action=stageAll]").click();
    hear({ command: "refresh" });
    hear(answer("workingTreeStage", STATUS, "index.lock: File exists."));
    expect(alert()).toBe("index.lock: File exists.");

    // The read the refresh asked for, out and back.
    expect(mock.sentMessages.at(-1)).toEqual({ command: "workingTreeLoad" });
    expect(alert()).toBe("index.lock: File exists.");
    hear(answer("workingTreeLoad"));
    expect(alert()).toBe("index.lock: File exists.");
    // A later refresh, from the file watcher.
    hear({ command: "refresh" });
    hear(answer("workingTreeLoad"));
    expect(alert()).toBe("index.lock: File exists.");

    // The viewer's next change starts afresh.
    button("[data-action=stageAll]").click();
    expect(alert()).toBe("");
    hear(answer("workingTreeStage"));
    expect(alert()).toBe("");
  });

  it("says why a read failed, until a read succeeds", async () => {
    await load(true);
    const alert = () => panel().querySelector("[role=alert]")!.textContent;

    hear(answer("workingTreeLoad", null, "not a git repository"));
    expect(alert()).toBe("not a git repository");

    hear({ command: "refresh" });
    hear(answer("workingTreeLoad"));
    expect(alert()).toBe("");
  });

  it("keeps a failed change's reason over a read that fails after it", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));
    const alert = () => panel().querySelector("[role=alert]")!.textContent;

    button("[data-action=stageAll]").click();
    hear(answer("workingTreeStage", STATUS, "index.lock: File exists."));
    hear({ command: "refresh" });
    hear(answer("workingTreeLoad", null, "not a git repository"));
    expect(alert()).toBe("index.lock: File exists.");

    // Nor does a read that succeeds after that clear it: the next change does.
    hear({ command: "refresh" });
    hear(answer("workingTreeLoad"));
    expect(alert()).toBe("index.lock: File exists.");
  });

  it("reads itself anew when the graph refreshes, once the request out is answered", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;

    hear({ command: "refresh" });
    expect(mock.sentMessages).toEqual([{ command: "workingTreeLoad" }]);

    // A refresh while a request is out waits for its answer.
    hear({ command: "refresh" });
    expect(mock.sentMessages).toHaveLength(1);
    hear(answer("workingTreeLoad"));
    expect(mock.sentMessages).toEqual([
      { command: "workingTreeLoad" },
      { command: "workingTreeLoad" }
    ]);
  });

  it("says so when nothing has changed", async () => {
    await load(true);
    hear(answer("workingTreeLoad", { branch: "main", staged: [], unstaged: [], conflicted: [] }));

    expect(panel().querySelector(".wtClean")!.textContent).toBe("No changes.");
  });

  it("keeps the keyboard, caret and selection in the message box when an answer redraws the panel mid-sentence (#479)", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    box().focus();
    type("Half a sentence");
    box().setSelectionRange(5, 9, "backward");
    const blurred = vi.fn();
    box().addEventListener("blur", blurred);

    // The watcher woke the graph (#451): a refresh, the panel's read, its answer.
    hear({ command: "refresh" });
    expect(mock.sentMessages.at(-1)).toEqual({ command: "workingTreeLoad" });
    hear(answer("workingTreeLoad"));

    expect(document.activeElement).toBe(box());
    expect(blurred).not.toHaveBeenCalled();
    expect([box().selectionStart, box().selectionEnd, box().selectionDirection]).toEqual([
      5,
      9,
      "backward"
    ]);
    // What is typed next still goes where the user was typing.
    box().setRangeText(" more", box().selectionEnd, box().selectionEnd, "end");
    box().dispatchEvent(new Event("input", { bubbles: true }));
    expect(box().value).toBe("Half a se morentence");
  });

  it("lets the keyboard reach a file's button, and keeps it there across redraws", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;
    const stageReadme = () =>
      rows("unstaged")[0].querySelector<HTMLButtonElement>("[data-action=stage]")!;

    // Focusable, as no button is that is hidden from view rather than faded.
    stageReadme().focus();
    expect(document.activeElement).toBe(stageReadme());

    // A redraw with nothing moved: back on the same button of the same file.
    hear({ command: "refresh" });
    expect(document.activeElement).toBe(stageReadme());
    hear(answer("workingTreeLoad"));
    expect(document.activeElement).toBe(stageReadme());

    // Pressed, it waits for the answer without losing the keyboard.
    stageReadme().click();
    expect(document.activeElement).toBe(stageReadme());
    expect(stageReadme().getAttribute("aria-disabled")).toBe("true");

    // Staged, README.md leaves the list: the keyboard goes to the file that
    // took its place.
    hear(
      answer("workingTreeStage", {
        ...STATUS,
        staged: [...STATUS.staged, { path: "README.md", change: "modified" }],
        unstaged: STATUS.unstaged.slice(1)
      })
    );
    const next = rows("unstaged")[0];
    expect(next.dataset.path).toBe("docs/<new>.md");
    expect(document.activeElement).toBe(next.querySelector("[data-action=stage]"));
  });

  it("draws a long list cut short, says how many it left out, and still stages them all", async () => {
    const mock = await load(true);
    const many = Array.from({ length: 503 }, (_, i) => ({
      path: `out/file-${i}.js`,
      change: "untracked" as const
    }));
    hear(answer("workingTreeLoad", { ...STATUS, unstaged: many }));
    mock.sentMessages.length = 0;

    expect(rows("unstaged")).toHaveLength(500);
    expect(panel().querySelector(".wtMore")!.textContent).toBe("3 more files");
    expect(panel().querySelector('[data-area="unstaged"] .wtCount')!.textContent).toBe("503");

    button("[data-action=stageAll]").click();
    expect(mock.sentMessages).toEqual([
      { command: "workingTreeStage", paths: many.map((file) => file.path) }
    ]);
  });

  // A conflict (#410).
  it("offers a conflicted file to be opened the host's default way and to be marked resolved, and nothing to stage", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;
    const conflict = rows("conflicted")[0];

    expect(
      Array.from(conflict.querySelectorAll("button")).map((b) => b.getAttribute("aria-label"))
    ).toEqual(["Open to Resolve", "Mark Resolved"]);
    expect(conflict.querySelector("[data-action=stage]")).toBeNull();

    // No way named: the host's rule picks the merge tool or the merge
    // editor (#411).
    conflict.querySelector<HTMLButtonElement>("[data-action=openConflict]")!.click();
    hear(answer("workingTreeOpenConflict"));
    rows("conflicted")[0].querySelector<HTMLButtonElement>("[data-action=resolve]")!.click();

    expect(mock.sentMessages).toEqual([
      { command: "workingTreeOpenConflict", path: "both.txt" },
      { command: "workingTreeResolve", paths: ["both.txt"] }
    ]);
  });

  // The other way to open it (#411): its menu names both.
  describe("a conflicted file's menu", () => {
    /** The menus raised: their items' titles, and what to choose them by. */
    const raised: { titles: string[]; choose: (title: string) => void; source: HTMLElement }[] = [];
    const contextMenu: WorkingTreePanelOptions["contextMenu"] = (_event, items, source) => {
      const shown = items.filter((item) => item !== null);
      raised.push({
        titles: shown.map((item) => item.title),
        choose: (title) => shown.find((item) => item.title === title)!.onClick(),
        source
      });
    };
    afterEach(() => {
      raised.length = 0;
    });

    it("offers the merge editor and the merge tool by name, asking for the one chosen", async () => {
      const mock = await load(true, { contextMenu });
      hear(answer("workingTreeLoad"));
      mock.sentMessages.length = 0;

      rows("conflicted")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      expect(raised.map((menu) => menu.titles)).toEqual([
        ["Open in Merge Editor", "Open in Merge Tool"]
      ]);
      expect(raised[0].source).toBe(rows("conflicted")[0]);
      raised[0].choose("Open in Merge Editor");
      hear(answer("workingTreeOpenConflict"));

      rows("conflicted")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      raised[1].choose("Open in Merge Tool");

      expect(mock.sentMessages).toEqual([
        { command: "workingTreeOpenConflict", path: "both.txt", using: "mergeEditor" },
        { command: "workingTreeOpenConflict", path: "both.txt", using: "mergeTool" }
      ]);
    });

    it("is raised from the keyboard on a conflicted row, which takes the keyboard for it", async () => {
      await load(true, { contextMenu });
      hear(answer("workingTreeLoad"));
      const row = rows("conflicted")[0];

      expect(row.getAttribute("tabindex")).toBe("0");
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true })
      );
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true }));

      expect(raised.map((menu) => menu.titles)).toEqual([
        ["Open in Merge Editor", "Open in Merge Tool"],
        ["Open in Merge Editor", "Open in Merge Tool"]
      ]);
    });

    it("is on no other row, and on none while a request is out", async () => {
      const mock = await load(true, { contextMenu });
      hear(answer("workingTreeLoad"));

      rows("unstaged")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      button("[data-action=stageAll]").click();
      rows("conflicted")[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));

      expect(raised).toEqual([]);
      expect(mock.sentMessages.at(-1)).toMatchObject({ command: "workingTreeStage" });
    });

    it("is not there without a context menu to raise, nor is the row focusable for it", async () => {
      await load(true);
      hear(answer("workingTreeLoad"));
      const row = rows("conflicted")[0];

      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      row.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(row.hasAttribute("tabindex")).toBe(false);
    });
  });

  // #702: a rebase moving child branches along says, under its name, which
  // branch it is on and how many are left; any other says nothing more.
  it("says which branch a rebase moving child branches is on, and how many are left", async () => {
    await load(true);
    const detail = () => panel().querySelector(".wtOperation .wtOperationDetail");

    hear(
      answer("workingTreeLoad", {
        ...STATUS,
        operation: "rebase",
        childRebase: { branch: "<feature-b>", remaining: 2 }
      })
    );
    expect(panel().querySelector(".wtOperationTitle")!.textContent).toBe("Rebase in progress");
    expect(detail()?.textContent).toBe("Moving <feature-b>, 2 left");

    hear(
      answer("workingTreeLoad", {
        ...STATUS,
        operation: "rebase",
        childRebase: { branch: null, remaining: 1 }
      })
    );
    expect(detail()?.textContent).toBe("1 left");

    hear(answer("workingTreeLoad", { ...STATUS, operation: "rebase" }));
    expect(panel().querySelector(".wtOperationTitle")!.textContent).toBe("Rebase in progress");
    expect(detail()).toBeNull();
  });

  it("names the operation in progress, continued only once no conflict is left, or aborted", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad", { ...STATUS, operation: "cherrypick" }));
    mock.sentMessages.length = 0;
    const bar = () => panel().querySelector<HTMLElement>(".wtOperation")!;

    expect(bar().querySelector(".wtOperationTitle")!.textContent).toBe("Cherry-pick in progress");
    expect(button("[data-action=continue]").getAttribute("aria-disabled")).toBe("true");
    button("[data-action=continue]").click();
    expect(mock.sentMessages).toEqual([]);

    hear(answer("workingTreeResolve", { ...STATUS, conflicted: [], operation: "cherrypick" }));
    expect(button("[data-action=continue]").hasAttribute("aria-disabled")).toBe(false);
    button("[data-action=continue]").click();
    expect(mock.sentMessages).toEqual([{ command: "workingTreeContinue" }]);
    hear(answer("workingTreeContinue", { ...STATUS, conflicted: [], operation: "cherrypick" }));
    button("[data-action=abort]").click();
    expect(mock.sentMessages).toEqual([
      { command: "workingTreeContinue" },
      { command: "workingTreeAbort" }
    ]);

    // Done with, it goes.
    hear(answer("workingTreeAbort", { ...STATUS, conflicted: [] }));
    expect(panel().querySelector(".wtOperation")).toBeNull();
  });

  it("collapses by its heading's chevron, reads nothing while collapsed, and reads anew once opened", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;
    const chevron = panel().querySelector<HTMLButtonElement>(".sideViewTitle")!;

    chevron.click();
    hear({ command: "refresh" });

    expect(isOpen()).toBe(false);
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    // Nothing read; the closing kept (the panel's open state, below).
    expect(mock.sentMessages).toEqual([
      { command: "sideViewSectionOpen", section: "changes", open: false }
    ]);
    mock.sentMessages.length = 0;

    chevron.click();
    expect(isOpen()).toBe(true);
    expect(mock.sentMessages).toEqual([
      { command: "sideViewSectionOpen", section: "changes", open: true },
      { command: "workingTreeLoad" }
    ]);
  });
});

/** `key` pressed on `target`, as the keyboard sends it. */
const press = (target: Element, key: string) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

// A file's diff (#460): a row of the staged or unstaged list opens it in the
// diff viewer, where its hunks are staged or unstaged (#406).
// The view's open state is the app's, as the column's other views' are: a new
// Tab and the next launch open it as the user last left it.
/** What `mock`'s page told the host of the views' open state. */
const remembered = (mock: { sentMessages: unknown[] }) =>
  mock.sentMessages.filter((msg) => (msg as { command: string }).command === "sideViewSectionOpen");

describe("the working tree panel's open state", () => {
  it("tells the host each time its heading's chevron opens or closes it", async () => {
    const mock = await load(true);
    const title = panel().querySelector<HTMLElement>(".sideViewTitle")!;

    title.click();
    title.click();

    expect(remembered(mock)).toEqual([
      { command: "sideViewSectionOpen", section: "changes", open: false },
      { command: "sideViewSectionOpen", section: "changes", open: true }
    ]);
  });

  it("tells the host when Open Source Control View opens it, and not when it is open already", async () => {
    const mock = await load(false);
    hear({ command: "workingTreeShow" });
    hear(answer("workingTreeLoad"));
    hear({ command: "workingTreeShow" });

    expect(remembered(mock)).toEqual([
      { command: "sideViewSectionOpen", section: "changes", open: true }
    ]);
  });
});

/** A tree's worth of changes: folders to compact, sort and act on. */
const TREE_STATUS: WorkingTreeStatus = {
  branch: "main",
  staged: [{ path: "src/app/a.ts", change: "modified" }],
  unstaged: [
    { path: "z.txt", change: "modified" },
    { path: "src/lib/deep/one.ts", change: "modified" },
    { path: "src/lib/deep/two.ts", change: "untracked" },
    { path: "src/b.ts", change: "deleted" },
    { path: "docs/guide.md", change: "modified" }
  ],
  conflicted: []
};

const folderRow = (area: string, folder: string) =>
  panel().querySelector<HTMLElement>(`.wtFolder[data-area="${area}"][data-folder="${folder}"]`)!;
const heading = (action: string) =>
  panel().querySelector<HTMLButtonElement>(`.sideViewActions [data-action=${action}]`)!;
/** The actions of `row`'s buttons, in order. */
const actions = (row: HTMLElement) =>
  Array.from(row.querySelectorAll<HTMLElement>("button")).map((b) => b.dataset.action);
/** What the unstaged list draws, in order: a folder as `name/`, a file by
 *  its name. */
const drawn = (area: string) =>
  Array.from(
    panel().querySelectorAll<HTMLElement>(
      `[data-area="${area}"].wtFolder, [data-area="${area}"].wtFile`
    )
  ).map((row) =>
    row.classList.contains("wtFolder")
      ? `${row.querySelector(".wtName")!.textContent}/`
      : row.querySelector(".wtName")!.textContent
  );

// The lists as VS Code's Changes view draws them: a list or a tree, with the
// buttons it shows on a row, a folder and a group.
describe("the working tree panel's tree and quick actions", () => {
  it("switches to a tree of folders and back by its heading's button, and keeps the choice", async () => {
    await load(true);
    hear(answer("workingTreeLoad", TREE_STATUS));
    expect(heading("viewMode").title).toBe("View as Tree");
    expect(panel().querySelector(".wtFolder")).toBeNull();

    heading("viewMode").click();

    // Folders first, then files, each by name; a folder holding one folder
    // and no file drawn with it, as VS Code compacts them.
    expect(drawn("unstaged")).toEqual([
      "docs/",
      "guide.md",
      "src/",
      "lib/deep/",
      "one.ts",
      "two.ts",
      "b.ts",
      "z.txt"
    ]);
    // Named alone in the tree; its folder is the row above.
    expect(rows("unstaged")[0].querySelector(".wtDir")!.textContent).toBe("");
    expect(heading("viewMode").title).toBe("View as List");
    expect(localStorage.getItem("ging.changes.viewMode")).toBe("tree");
  });

  it("starts as the tree the viewer left it, and collapses a folder by click or the keyboard", async () => {
    await load(true, { confirm: true }, true, { "ging.changes.viewMode": "tree" });
    hear(answer("workingTreeLoad", TREE_STATUS));

    folderRow("unstaged", "src").click();
    expect(folderRow("unstaged", "src").getAttribute("aria-expanded")).toBe("false");
    expect(drawn("unstaged")).toEqual(["docs/", "guide.md", "src/", "z.txt"]);

    folderRow("unstaged", "src").focus();
    folderRow("unstaged", "src").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
    );
    expect(drawn("unstaged")).toContain("one.ts");
    expect(document.activeElement).toBe(folderRow("unstaged", "src"));
  });

  it("stages, unstages and discards a whole folder from its row", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad", TREE_STATUS));
    heading("viewMode").click();
    mock.sentMessages.length = 0;
    const act = (area: string, folder: string, action: string) =>
      folderRow(area, folder).querySelector<HTMLButtonElement>(`[data-action=${action}]`)!.click();

    act("unstaged", "src/lib/deep", "stage");
    hear(answer("workingTreeStage", TREE_STATUS));
    act("staged", "src/app", "unstage");
    hear(answer("workingTreeUnstage", TREE_STATUS));
    act("unstaged", "src", "discard");

    expect(mock.sentMessages).toEqual([
      { command: "workingTreeStage", paths: ["src/lib/deep/one.ts", "src/lib/deep/two.ts"] },
      { command: "workingTreeUnstage", paths: ["src/app/a.ts"] }
    ]);
    // Asked first, how many files and how many of them untracked.
    expect(mock.asked).toHaveLength(1);
    expect(mock.asked[0].html).toBe("Discard the changes in 3 files? 1 of them are untracked.");
    expect(mock.asked[0].actionName).toBe("Discard");
    mock.asked[0].confirmed();
    expect(mock.sentMessages.at(-1)).toEqual({
      command: "workingTreeDiscard",
      paths: ["src/lib/deep/one.ts", "src/lib/deep/two.ts", "src/b.ts"]
    });
  });

  it("offers Open File, Discard and Stage on an unstaged row, Open File and Unstage on a staged one", async () => {
    await load(true);
    hear(answer("workingTreeLoad", TREE_STATUS));

    expect(actions(rows("unstaged")[0])).toEqual(["openFile", "discard", "stage"]);
    expect(actions(rows("staged")[0])).toEqual(["openFile", "unstage"]);
    // Nothing to open of a file that is gone.
    expect(actions(rows("unstaged").find((r) => r.dataset.path === "src/b.ts")!)).toEqual([
      "discard",
      "stage"
    ]);
    // The groups' own: Discard All and Stage All, Unstage All.
    const groupActions = (area: string) =>
      Array.from(
        panel().querySelectorAll<HTMLElement>(`[data-area="${area}"] .wtGroupHeader [data-action]`)
      ).map((b) => b.dataset.action);
    expect(groupActions("unstaged")).toEqual(["toggleGroup", "discardAll", "stageAll"]);
    expect(groupActions("staged")).toEqual(["toggleGroup", "unstageAll"]);
  });

  it("opens a file from its row's button, and nothing else", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad", TREE_STATUS));
    mock.sentMessages.length = 0;

    rows("unstaged")[0].querySelector<HTMLButtonElement>("[data-action=openFile]")!.click();

    expect(mock.sentMessages).toEqual([{ command: "workingTreeOpenFile", path: "z.txt" }]);
  });

  it("asks before discarding one file, deleting an untracked one, and every change, and does nothing unless told to", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad", TREE_STATUS));
    mock.sentMessages.length = 0;
    const discardOf = (path: string) =>
      rows("unstaged")
        .find((r) => r.dataset.path === path)!
        .querySelector<HTMLButtonElement>("[data-action=discard]")!;

    discardOf("z.txt").click();
    discardOf("src/lib/deep/two.ts").click();
    button("[data-action=discardAll]").click();

    expect(mock.asked.map(({ html, actionName }) => [html, actionName])).toEqual([
      ["Discard the changes in <b>z.txt</b>?", "Discard"],
      // Escaped as markup, as every name in the dialog is.
      ["Delete <b>src&#x2F;lib&#x2F;deep&#x2F;two.ts</b>?", "Delete"],
      ["Discard the changes in 5 files? 1 of them are untracked.", "Discard"]
    ]);
    // Not answered yes: nothing asked of the host.
    expect(mock.sentMessages).toEqual([]);

    mock.asked[1].confirmed();
    expect(mock.sentMessages).toEqual([
      { command: "workingTreeDiscard", paths: ["src/lib/deep/two.ts"] }
    ]);
  });

  it("offers no Discard where there is no dialog to ask in", async () => {
    await load(true, {});
    hear(answer("workingTreeLoad", TREE_STATUS));

    expect(panel().querySelector("[data-action=discard], [data-action=discardAll]")).toBeNull();
  });
});

describe("the working tree panel's diffs", () => {
  async function opening() {
    const opened: [string, string][] = [];
    const mock = await load(true, {
      showDiff: (file, area) => opened.push([file.path, area])
    });
    hear(answer("workingTreeLoad"));
    mock.sentMessages.length = 0;
    return { mock, opened };
  }

  it("opens a staged or unstaged file's diff by click, Enter or Space on its row", async () => {
    const { mock, opened } = await opening();

    rows("unstaged")[0].querySelector<HTMLElement>(".wtName")!.click();
    press(rows("staged")[0], "Enter");
    press(rows("unstaged")[1], " ");

    expect(opened).toEqual([
      ["README.md", "unstaged"],
      ["src/moved name.ts", "staged"],
      ["docs/<new>.md", "unstaged"]
    ]);
    // Opening asks nothing of the working tree.
    expect(mock.sentMessages).toEqual([]);
  });

  it("opens nothing from a row's own button, nor a conflict's or a submodule's row", async () => {
    const { opened } = await opening();

    press(rows("unstaged")[0].querySelector("[data-action=stage]")!, "Enter");
    rows("conflicted")[0].click();
    rows("unstaged")[2].click();

    expect(opened).toEqual([]);
    expect(rows("conflicted")[0].tabIndex).toBe(-1);
    expect(rows("unstaged")[2].hasAttribute("tabindex")).toBe(false);
    expect(rows("unstaged")[0].getAttribute("tabindex")).toBe("0");
  });

  it("makes no row a way in to a diff without a viewer to open it in", async () => {
    await load(true, {});
    hear(answer("workingTreeLoad"));

    expect(panel().querySelectorAll(".wtFile[tabindex]")).toHaveLength(0);
  });
});

// Amend and sign-off (#407): two tick boxes under the message. The host's
// answers say what an amend would start from, and refuse an amend of a pushed
// HEAD until the user says to go on, asked in the page's own dialog.
describe("the working tree panel's amend and sign-off", () => {
  const tick = (action: "amend" | "signOff", on = true) => {
    const input = panel().querySelector<HTMLInputElement>(`input[data-action="${action}"]`)!;
    input.checked = on;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const tickBox = (action: string) =>
    panel().querySelector<HTMLInputElement>(`input[data-action="${action}"]`)!;
  const commitButton = () => button(".wtCommitButton");
  const alert = () => panel().querySelector("[role=alert]")!.textContent;

  it("starts unticked, Amend filling an empty message box with HEAD's message and taking it back untouched", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));
    expect(tickBox("amend").checked).toBe(false);
    expect(tickBox("signOff").checked).toBe(false);
    expect(commitButton().textContent).toBe("Commit");

    tick("amend");
    expect(box().value).toBe(HEAD_MESSAGE);
    expect(commitButton().textContent).toBe("Amend Commit");

    tick("amend", false);
    expect(box().value).toBe("");
    expect(commitButton().textContent).toBe("Commit");
  });

  it("keeps what the user wrote, before Amend is ticked or after", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));

    type("Mine");
    tick("amend");
    expect(box().value).toBe("Mine");
    tick("amend", false);
    expect(box().value).toBe("Mine");

    type("");
    tick("amend");
    type(`${HEAD_MESSAGE} (reworded)`);
    tick("amend", false);
    expect(box().value).toBe(`${HEAD_MESSAGE} (reworded)`);
  });

  it("amends with nothing staged, the message alone, and says which flags it asks for", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad", { ...STATUS, staged: [] }));
    expect(commitButton().getAttribute("aria-disabled")).toBe("true");

    tick("amend");
    tick("signOff");
    expect(commitButton().hasAttribute("aria-disabled")).toBe(false);
    mock.sentMessages.length = 0;
    commitButton().click();

    expect(mock.sentMessages).toEqual([
      { command: "workingTreeCommit", message: HEAD_MESSAGE, amend: true, signOff: true }
    ]);
  });

  it("signs a plain commit off, and keeps Sign off ticked while Amend unticks once done", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    tick("signOff");
    type("Signed");
    mock.sentMessages.length = 0;
    commitButton().click();
    expect(mock.sentMessages).toEqual([
      { command: "workingTreeCommit", message: "Signed", signOff: true }
    ]);
    hear(answer("workingTreeCommit"));

    tick("amend");
    commitButton().click();
    hear(answer("workingTreeCommit"));

    expect(tickBox("amend").checked).toBe(false);
    expect(tickBox("signOff").checked).toBe(true);
    expect(box().value).toBe("");
  });

  it("offers no amend when HEAD cannot be amended, saying why, and unticks it when that comes about", async () => {
    await load(true);
    hear(answer("workingTreeLoad", STATUS, null, { amend: { possible: false, reason: "unborn" } }));
    expect(tickBox("amend").disabled).toBe(true);
    expect(tickBox("amend").closest("label")!.title).toBe("No commit yet.");

    hear(answer("workingTreeLoad"));
    tick("amend");
    expect(box().value).toBe(HEAD_MESSAGE);

    // A merge stopped on a conflict, as the next read finds.
    hear({ command: "refresh" });
    hear(answer("workingTreeLoad", STATUS, null, { amend: { possible: false, reason: "merge" } }));

    expect(tickBox("amend").checked).toBe(false);
    expect(tickBox("amend").disabled).toBe(true);
    expect(tickBox("amend").closest("label")!.title).toBe("A merge is in progress.");
    expect(box().value).toBe("");
  });

  it("asks before amending a pushed HEAD, and asks the host again only once told to go on", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    tick("amend");
    commitButton().click();
    const refused = {
      refused: {
        kind: "pushed" as const,
        head: "c0ffee",
        remoteBranches: ["origin/main", "up<stream>/main", "fork/a", "fork/b"]
      }
    };
    mock.sentMessages.length = 0;

    hear(answer("workingTreeCommit", STATUS, null, refused));

    // Nothing failed, nothing is sent yet: a question, in the page's dialog,
    // naming the first three branches, each escaped.
    expect(alert()).toBe("");
    expect(mock.sentMessages).toEqual([]);
    expect(mock.asked).toHaveLength(1);
    expect(mock.asked[0].html).toBe(
      "Already on <b>origin&#x2F;main</b>, <b>up&lt;stream&gt;&#x2F;main</b>, <b>fork&#x2F;a</b>, …. Amend &lt;it&gt; anyway?"
    );
    expect(mock.asked[0].actionName).toBe("Amend");
    // The message stays while the question stands.
    expect(box().value).toBe(HEAD_MESSAGE);

    mock.asked[0].confirmed();

    expect(mock.sentMessages).toEqual([
      {
        command: "workingTreeCommit",
        message: HEAD_MESSAGE,
        amend: true,
        rewritePushed: "c0ffee"
      }
    ]);
  });

  it("asks again about the new HEAD when HEAD moved before the yes reached the host", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    tick("amend");
    commitButton().click();
    hear(answer("workingTreeCommit", STATUS, null, pushedAs("aaa111")));
    mock.asked[0].confirmed();
    expect(mock.sentMessages.at(-1)).toEqual(
      expect.objectContaining({ amend: true, rewritePushed: "aaa111" })
    );

    // The host found HEAD elsewhere by then: refused again, for that commit.
    hear(answer("workingTreeCommit", STATUS, null, pushedAs("bbb222")));

    expect(mock.asked).toHaveLength(2);
    mock.asked[1].confirmed();
    expect(mock.sentMessages.at(-1)).toEqual({
      command: "workingTreeCommit",
      message: HEAD_MESSAGE,
      amend: true,
      rewritePushed: "bbb222"
    });
  });

  it("follows HEAD with a message left as Amend put it, and keeps Amend through a read that failed", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));
    tick("amend");
    expect(box().value).toBe(HEAD_MESSAGE);

    // Committed elsewhere: the untouched box takes the new HEAD's message.
    hear({ command: "refresh" });
    hear(answer("workingTreeLoad", STATUS, null, { amend: { possible: true, message: "Newer" } }));
    expect(box().value).toBe("Newer");

    // The basis could not be read this time: Amend stays as it was.
    hear({ command: "refresh" });
    hear(answer("workingTreeLoad", STATUS, "could not read", { amend: null }));
    expect(tickBox("amend").checked).toBe(true);
    expect(box().value).toBe("Newer");

    // Once edited, the box is the user's: HEAD moving again leaves it.
    type("Newer, edited");
    hear({ command: "refresh" });
    hear(answer("workingTreeLoad", STATUS, null, { amend: { possible: true, message: "Newest" } }));
    expect(box().value).toBe("Newer, edited");
  });

  it("leaves a pushed HEAD alone, its message kept, when the question is not answered yes", async () => {
    const mock = await load(true);
    hear(answer("workingTreeLoad"));
    tick("amend");
    commitButton().click();
    mock.sentMessages.length = 0;

    hear(
      answer("workingTreeCommit", STATUS, null, {
        refused: { kind: "pushed", head: "c0ffee", remoteBranches: ["origin/main"] }
      })
    );

    expect(mock.asked).toHaveLength(1);
    expect(mock.sentMessages).toEqual([]);
    expect(box().value).toBe(HEAD_MESSAGE);
    expect(tickBox("amend").checked).toBe(true);
  });

  it("says the warning instead, and amends nothing, with no dialog to ask in", async () => {
    const mock = await load(true, {});
    hear(answer("workingTreeLoad"));
    tick("amend");
    commitButton().click();
    mock.sentMessages.length = 0;

    hear(
      answer("workingTreeCommit", STATUS, null, {
        refused: { kind: "pushed", head: "c0ffee", remoteBranches: ["origin/main"] }
      })
    );

    expect(alert()).toBe("Already on origin/main. Amend <it> anyway?");
    expect(mock.sentMessages).toEqual([]);
  });

  it("says why the host declined a commit, in its own words", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));
    type("Anonymous");
    commitButton().click();

    hear(answer("workingTreeCommit", STATUS, null, { refused: { kind: "identityUnknown" } }));
    expect(alert()).toBe("Git does not know who you are.");
    expect(box().value).toBe("Anonymous");

    tick("amend");
    commitButton().click();
    hear(
      answer("workingTreeCommit", STATUS, null, {
        refused: { kind: "cannotAmend", reason: "rebase" }
      })
    );
    expect(alert()).toBe("A rebase is in progress.");
  });

  it("keeps the keyboard on a tick box across the redraw it makes", async () => {
    await load(true);
    hear(answer("workingTreeLoad"));
    tickBox("signOff").focus();

    tick("signOff");

    expect(document.activeElement).toBe(tickBox("signOff"));
    expect(tickBox("signOff").checked).toBe(true);

    // Amend rewrites the message box as well as the part around the tick
    // boxes (#479): the keyboard stays on the tick box, not on the box.
    tickBox("amend").focus();
    tick("amend");

    expect(document.activeElement).toBe(tickBox("amend"));
    expect(tickBox("amend").checked).toBe(true);
    expect(box().value).toBe(HEAD_MESSAGE);
  });
});
