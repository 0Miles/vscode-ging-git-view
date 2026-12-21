import type { MessageBoxOptions, OpenDialogOptions } from "electron";
import { describe, expect, it } from "vitest";

import { createRepoOpening } from "@ging/desktop/repoOpening";
import type { RepoToOpen } from "@ging/desktop/repoToOpen";

// Open Folder, Initialize Repository and a recent repository (#394), with the
// system's dialogs, the check of a folder, core's init and the Tabs all faked:
// what is asked, in which order, and what ends up opened.

type Answers = {
  /** The folder the dialog answers; `null` cancels it. */
  folder?: string | null;
  /** The folders the dialog answers, several chosen at once; over `folder`. */
  folders?: string[];
  /** The message box's button clicked. */
  button?: number;
  /** The repositories in each folder's subfolders; none by default. */
  subRepos?: Record<string, string[]>;
  /** What each folder names; a folder in none by default. */
  repos?: Record<string, RepoToOpen>;
  /** What init answers for a folder; `undefined` for a failure it has said. */
  init?: (folder: string) => { repo: string; created: boolean } | undefined;
  /** Known spellings, by the spelling git gives today (`TabWindow.resolve`). */
  spellings?: Record<string, string>;
  /** Held from answering until it settles, when set: a slow check. */
  checkHeld?: Promise<void>;
};

function make(answers: Answers = {}) {
  const asked: (["open", OpenDialogOptions] | ["box", MessageBoxOptions] | ["init", string])[] = [];
  const opened: string[] = [];
  /** Opened behind the one in front: the second and later of several. */
  const behind: string[] = [];
  const logged: string[] = [];
  /** The open asked for (#502), the check, and what came of the open, in order. */
  const steps: string[] = [];
  const opening = createRepoOpening({
    dialogs: {
      showOpenDialog: async (options) => {
        asked.push(["open", options]);
        const folders = answers.folders ?? (answers.folder ? [answers.folder] : []);
        return folders.length === 0
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: folders };
      },
      showMessageBox: async (options) => {
        asked.push(["box", options]);
        return { response: answers.button ?? 0 };
      }
    },
    l10n: { t: (key, ...args) => [key, ...args].join("|") },
    logger: { log: (line) => logged.push(line) },
    check: async (folder) => {
      steps.push(`check ${folder}`);
      await answers.checkHeld;
      return answers.repos?.[folder] ?? { unusable: folder, why: "notRepository" };
    },
    subRepos: async (folder) => {
      steps.push(`subRepos ${folder}`);
      return answers.subRepos?.[folder] ?? [];
    },
    openBehind: (repo) => {
      steps.push(`open behind ${repo}`);
      behind.push(repo);
    },
    initRepo: async (folder) => {
      asked.push(["init", folder]);
      return answers.init ? answers.init(folder) : { repo: `${folder}!`, created: true };
    },
    ask: () => {
      steps.push("ask");
      return {
        open: (repo) => {
          steps.push(`open ${repo}`);
          opened.push(repo);
        },
        drop: () => steps.push("drop")
      };
    },
    resolve: (repo) => answers.spellings?.[repo] ?? repo
  });
  return { opening, asked, opened, behind, logged, steps };
}

const FOLDER_DIALOG = (button: string): ["open", OpenDialogOptions] => [
  "open",
  { properties: ["openDirectory", "createDirectory"], buttonLabel: button }
];

/** Open Folder's dialog: several folders may be chosen at once. */
const FOLDERS_DIALOG: ["open", OpenDialogOptions] = [
  "open",
  {
    properties: ["openDirectory", "createDirectory", "multiSelections"],
    buttonLabel: "desktop.folderDialog.open"
  }
];

/** The error box saying why `path` opens nothing, in `key`'s words. */
const CANNOT_OPEN = (key: string, path: string): ["box", MessageBoxOptions] => [
  "box",
  { type: "error", message: "error.unableToLoadGitGraph", detail: `${key}|${path}` }
];

describe("Open Folder", () => {
  it("opens the repository the folder chosen is in", async () => {
    const h = make({
      folder: "C:\\work\\app\\src",
      repos: { "C:\\work\\app\\src": { repo: "C:/work/app" } }
    });
    await h.opening.openFolder();

    expect(h.asked).toEqual([FOLDERS_DIALOG]);
    expect(h.opened).toEqual(["C:/work/app"]);
    expect(h.logged).toEqual(["open folder: opening C:/work/app"]);
  });

  it("does nothing more when the dialog is cancelled", async () => {
    const h = make({ folder: null });
    await h.opening.openFolder();

    expect(h.asked).toEqual([FOLDERS_DIALOG]);
    expect(h.opened).toEqual([]);
  });

  it("offers to initialize a folder in no repository, and opens what it makes", async () => {
    const h = make({ folder: "/plain", button: 0 });
    await h.opening.openFolder();

    expect(h.asked).toEqual([
      FOLDERS_DIALOG,
      [
        "box",
        {
          type: "warning",
          message: "desktop.cannotOpenRepo|/plain",
          buttons: ["desktop.initThisFolder", "dialog.cancel"],
          defaultId: 0,
          cancelId: 1
        }
      ],
      ["init", "/plain"]
    ]);
    expect(h.opened).toEqual(["/plain!"]);
  });

  it("leaves a folder in no repository as it is when the offer is declined", async () => {
    const h = make({ folder: "/plain", button: 1 });
    await h.opening.openFolder();

    expect(h.asked.map(([what]) => what)).toEqual(["open", "box"]);
    expect(h.opened).toEqual([]);
  });

  it("opens every folder chosen at once, the first in front and the rest behind it", async () => {
    const h = make({
      folders: ["/a", "/b/src", "/c", "/a"],
      repos: { "/a": { repo: "/a" }, "/b/src": { repo: "/b" }, "/c": { repo: "/c" } }
    });
    await h.opening.openFolder();

    expect(h.asked).toEqual([FOLDERS_DIALOG]);
    expect(h.opened).toEqual(["/a"]);
    // Each once, in the order chosen.
    expect(h.behind).toEqual(["/b", "/c"]);
    expect(h.steps).toEqual([
      "ask",
      "check /a",
      "check /b/src",
      "check /c",
      "check /a",
      "open /a",
      "open behind /b",
      "open behind /c",
      "drop"
    ]);
  });

  it("offers the repositories in a plain folder's subfolders, and opens them all", async () => {
    const h = make({ folder: "/work", subRepos: { "/work": ["/work/api", "/work/web"] } });
    await h.opening.openFolder();

    expect(h.asked).toEqual([
      FOLDERS_DIALOG,
      [
        "box",
        {
          type: "question",
          message: "desktop.openSubRepos.message|/work|2",
          detail: "• api\n• web",
          buttons: ["desktop.openSubRepos.open", "dialog.cancel"],
          defaultId: 0,
          cancelId: 1
        }
      ]
    ]);
    expect(h.opened).toEqual(["/work/api"]);
    expect(h.behind).toEqual(["/work/web"]);
  });

  it("lists only so many subfolders' repositories, and says how many more", async () => {
    const many = Array.from({ length: 18 }, (_, i) => `/work/r${i + 1}`);
    const h = make({ folder: "/work", subRepos: { "/work": many } });
    await h.opening.openFolder();

    const box = h.asked[1][1] as MessageBoxOptions;
    const lines = box.detail!.split("\n");
    expect(lines).toHaveLength(16);
    expect(lines[14]).toBe("• r15");
    expect(lines[15]).toBe("desktop.openSubRepos.more|3");
    expect([...h.opened, ...h.behind]).toEqual(many);
  });

  it("opens none of the subfolders' repositories when the offer is declined, nor offers Initialize", async () => {
    const h = make({ folder: "/work", button: 1, subRepos: { "/work": ["/work/api"] } });
    await h.opening.openFolder();

    expect(h.asked.map(([what]) => what)).toEqual(["open", "box"]);
    expect(h.opened).toEqual([]);
    expect(h.behind).toEqual([]);
    expect(h.steps).toEqual(["ask", "check /work", "subRepos /work", "drop"]);
  });

  it("asks of each plain folder chosen in turn, and opens what each gave together", async () => {
    const h = make({
      folders: ["/repo", "/work", "/empty"],
      repos: { "/repo": { repo: "/repo" } },
      subRepos: { "/work": ["/work/api"] }
    });
    await h.opening.openFolder();

    // The subfolders' offer, then Initialize for the folder with none.
    expect(h.asked.map(([what]) => what)).toEqual(["open", "box", "box", "init"]);
    expect(h.opened).toEqual(["/repo"]);
    expect(h.behind).toEqual(["/work/api", "/empty!"]);
  });

  it("looks in no subfolders of a bare repository or a .git folder", async () => {
    const h = make({
      folder: "/srv/app.git",
      repos: { "/srv/app.git": { unusable: "/srv/app.git", why: "noWorkTree" } },
      subRepos: { "/srv/app.git": ["/srv/app.git/x"] }
    });
    await h.opening.openFolder();

    expect(h.steps).toEqual(["ask", "check /srv/app.git", "drop"]);
  });

  it("offers no Initialize for a bare repository or a .git folder, and says why", async () => {
    const h = make({
      folder: "/srv/app.git",
      repos: { "/srv/app.git": { unusable: "/srv/app.git", why: "noWorkTree" } }
    });
    await h.opening.openFolder();

    expect(h.asked).toEqual([FOLDERS_DIALOG, CANNOT_OPEN("desktop.noWorkTree", "/srv/app.git")]);
    expect(h.opened).toEqual([]);
  });
});

describe("Initialize Repository", () => {
  it("makes a repository in the folder chosen and opens it", async () => {
    const h = make({ folder: "/new" });
    // A folder chosen: nothing for the menu to put back (#588).
    expect(await h.opening.initRepo()).toBe(true);

    expect(h.asked).toEqual([FOLDER_DIALOG("desktop.folderDialog.initialize"), ["init", "/new"]]);
    expect(h.opened).toEqual(["/new!"]);
    expect(h.logged).toEqual(["init: made a repository in /new!"]);
  });

  it("opens a folder that already is a repository as it is", async () => {
    const h = make({ folder: "/repo", init: () => ({ repo: "/repo", created: false }) });
    await h.opening.initRepo();

    expect(h.opened).toEqual(["/repo"]);
    expect(h.logged).toEqual(["init: /repo already is a repository, opening it"]);
  });

  it("opens nothing when init could not make one (it has said why)", async () => {
    const h = make({ folder: "/locked", init: () => undefined });
    // It has said why in a box: a folder was chosen all the same.
    expect(await h.opening.initRepo()).toBe(true);

    expect(h.opened).toEqual([]);
  });

  it("asks nothing of git when the dialog is cancelled", async () => {
    const h = make({ folder: null });
    // Cancelled: the menu puts back the Tab it was asked from (#588).
    expect(await h.opening.initRepo()).toBe(false);

    expect(h.asked).toEqual([FOLDER_DIALOG("desktop.folderDialog.initialize")]);
  });
});

describe("a repository of the recent list", () => {
  it("opens when it still is one", async () => {
    const h = make({ repos: { "/a": { repo: "/a" } } });
    await h.opening.openRecent("/a");

    expect(h.opened).toEqual(["/a"]);
    expect(h.asked).toEqual([]);
  });

  it("opens when git spells it otherwise today, as the known set knows it (#413)", async () => {
    const h = make({
      repos: { "C:/Work/app": { repo: "c:/work/app" } },
      spellings: { "c:/work/app": "C:/Work/app" }
    });
    await h.opening.openRecent("C:/Work/app");

    expect(h.opened).toEqual(["C:/Work/app"]);
    expect(h.asked).toEqual([]);
  });

  it("says its folder is not there when it is not, rather than that it is no repository", async () => {
    const h = make({ repos: { "/gone": { unusable: "/gone", why: "missing" } } });
    await h.opening.openRecent("/gone");

    expect(h.opened).toEqual([]);
    expect(h.asked).toEqual([CANNOT_OPEN("desktop.folderNotFound", "/gone")]);
    expect(h.logged).toEqual(["recent: cannot open /gone (missing)"]);
  });

  it("says why when its folder is no repository any more, and opens nothing", async () => {
    const h = make();
    await h.opening.openRecent("/plain");

    expect(h.opened).toEqual([]);
    expect(h.asked).toEqual([CANNOT_OPEN("desktop.cannotOpenRepo", "/plain")]);
  });

  it("does not open the repository around its folder in its place", async () => {
    const h = make({ repos: { "/outer/inner": { repo: "/outer" } } });
    await h.opening.openRecent("/outer/inner");

    expect(h.opened).toEqual([]);
    expect(h.asked).toEqual([CANNOT_OPEN("desktop.cannotOpenRepo", "/outer/inner")]);
    expect(h.logged).toEqual(["recent: cannot open /outer/inner, it is inside /outer now"]);
  });
});

describe("the open asked for (#502)", () => {
  it("is asked before the recent repository is checked, and opened once it is", async () => {
    let answer!: () => void;
    const h = make({
      repos: { "/a": { repo: "/a" } },
      checkHeld: new Promise<void>((resolve) => {
        answer = resolve;
      })
    });
    const opening = h.opening.openRecent("/a");
    await Promise.resolve();

    // Still checking: the open is asked for already.
    expect(h.steps).toEqual(["ask", "check /a"]);
    answer();
    await opening;
    expect(h.steps).toEqual(["ask", "check /a", "open /a", "drop"]);
  });

  it("is asked before the folder dialog, and dropped when nothing opens", async () => {
    const cancelled = make({ folder: null });
    await cancelled.opening.openFolder();
    expect(cancelled.steps).toEqual(["ask", "drop"]);

    const none = make();
    await none.opening.openRecent("/plain");
    expect(none.steps).toEqual(["ask", "check /plain", "drop"]);
  });

  it("is what Initialize Repository opens what it made through", async () => {
    const h = make({ folder: "/new" });
    await h.opening.initRepo();
    expect(h.steps).toEqual(["ask", "open /new!", "drop"]);
  });
});
