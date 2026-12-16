import path from "node:path";

import { describe, expect, it } from "vitest";

import type { L10nArg } from "@ging/core/host/ports";
import type { DiffRequest, FileRequest } from "@ging/desktop/diffViewer";
import {
  createDesktopOpener,
  type FileFacts,
  opensDirectly,
  type OsShell
} from "@ging/desktop/ports/opener";
import type { UnmergeableReason } from "@ging/shared/backend/types";

// The desktop Opener (#391), over a fake of what the system opens things
// with and of the file system: nothing here starts a program, a browser or a
// terminal, and the links and modes are the fake's.

const REPO = path.resolve("/work/repo");
const at = (...parts: string[]) => path.join(REPO, ...parts);

/** A file system of `links` (path → where it leads) and `modes` (real path →
 *  permission bits); any other path is its own real path, mode 0o644. A path
 *  under `missing` does not exist. */
function fakeFiles(
  links: Record<string, string> = {},
  modes: Record<string, number> = {},
  missing: string[] = []
): FileFacts {
  return {
    realpath: async (file) => {
      const normal = path.normalize(file);
      if (missing.includes(normal)) throw new Error(`ENOENT: ${normal}`);
      return links[normal] ?? path.resolve(normal);
    },
    mode: async (file) => modes[file] ?? 0o644
  };
}

function setUp({
  platform = "linux" as NodeJS.Platform,
  env = {} as NodeJS.ProcessEnv,
  files = fakeFiles(),
  openPath = async (_file: string) => "",
  openTerminal = async (_cwd: string, _title: string) => {},
  showDiff = async (_request: DiffRequest): Promise<boolean> => true,
  showFile = async (_request: FileRequest): Promise<boolean> => true,
  mergeToolConfigured = null as string | null,
  unmergeable = async (_filePath: string): Promise<UnmergeableReason | null> => null,
  showMerge = async (_filePath: string): Promise<boolean> => true
} = {}) {
  const calls: unknown[][] = [];
  const logged: string[] = [];
  const os: OsShell = {
    openPath: (file) => {
      calls.push(["openPath", file]);
      return openPath(file);
    },
    showItemInFolder: (file) => calls.push(["showItemInFolder", file]),
    openExternal: async (url) => {
      calls.push(["openExternal", url]);
    },
    openTerminal: (cwd, title) => {
      calls.push(["openTerminal", cwd, title]);
      return openTerminal(cwd, title);
    }
  };
  const opener = createDesktopOpener({
    os,
    prompts: {
      showError: async (message) => {
        calls.push(["showError", message]);
        return undefined;
      },
      showInformation: async (message) => {
        calls.push(["showInformation", message]);
        return undefined;
      }
    },
    l10n: { t: (key: string, ...args: L10nArg[]) => [key, ...args].join(" ") },
    logger: {
      log: (line) => logged.push(line),
      logError: (line) => logged.push(`ERROR: ${line}`)
    },
    repoRoot: () => REPO,
    showDiff: (request) => {
      calls.push(["showDiff", request]);
      return showDiff(request);
    },
    showFile: (request) => {
      calls.push(["showFile", request]);
      return showFile(request);
    },
    platform,
    env,
    files,
    conflicts: {
      configuredMergeTool: async () => mergeToolConfigured,
      unmergeable: (filePath) => {
        calls.push(["unmergeable", filePath]);
        return unmergeable(filePath);
      },
      showMerge: (filePath) => {
        calls.push(["showMerge", filePath]);
        return showMerge(filePath);
      },
      mergeTool: (filePath) => calls.push(["mergeTool", filePath])
    }
  });
  return { opener, calls, logged };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the desktop Opener's openFile", () => {
  it("opens a file of a type it knows only to be shown with the system's program", async () => {
    const { opener, calls, logged } = setUp();

    await opener.openFile(`${REPO}/src/a.txt`);

    expect(calls).toEqual([["openPath", at("src", "a.txt")]]);
    expect(logged).toEqual([]);
  });

  it("rejects, saying why in the log, when the system could not open the file", async () => {
    const { opener, logged } = setUp({ openPath: async () => "Failed to open path" });

    await expect(opener.openFile(at("a.txt"))).rejects.toThrow("Failed to open path");
    expect(logged).toEqual([expect.stringMatching(/^ERROR: opener: not opening .*a\.txt/)]);
  });

  it.each(["setup.bat", "run.js", "tool.py", "page.html", "Makefile", "x.weird"])(
    "shows %s in its folder instead of opening it",
    async (name) => {
      const { opener, calls } = setUp({ platform: "win32" });

      await opener.openFile(at(name));

      expect(calls).toEqual([["showItemInFolder", at(name)]]);
    }
  );

  it("judges a link by the file it leads to", async () => {
    const files = fakeFiles({ [at("notes.txt")]: at("bin", "tool.exe") });
    const { opener, calls } = setUp({ platform: "win32", files });

    await opener.openFile(at("notes.txt"));

    expect(calls).toEqual([["showItemInFolder", at("bin", "tool.exe")]]);
  });

  it.each(["darwin", "linux"] as const)(
    "shows an executable file in its folder on %s, whatever its name",
    async (platform) => {
      const files = fakeFiles({}, { [at("notes.txt")]: 0o755, [at("run")]: 0o700 });
      const { opener, calls } = setUp({ platform, files });

      await opener.openFile(at("notes.txt"));
      await opener.openFile(at("run"));

      expect(calls).toEqual([
        ["showItemInFolder", at("notes.txt")],
        ["showItemInFolder", at("run")]
      ]);
    }
  );

  it.each(["a.bat.", "a.bat ", "a.bat. . "])(
    "reads no trailing dots or spaces as a Windows extension: %j",
    async (name) => {
      const { opener, calls } = setUp({ platform: "win32" });

      await opener.openFile(at(name));

      expect(calls).toEqual([["showItemInFolder", at(name)]]);
    }
  );

  it("refuses a Windows path naming a stream of a file", async () => {
    const { opener, calls, logged } = setUp({ platform: "win32" });

    await expect(opener.openFile("C:/work/repo/a.txt::$DATA")).rejects.toThrow(
      "not a plain file path"
    );
    expect(calls).toEqual([]);
    expect(logged).toEqual([expect.stringContaining("ERROR: opener: not opening")]);
  });

  const outside = path.resolve("/etc/passwd.txt");
  it.each([
    ["by `..`", `${REPO}/../other/a.txt`],
    ["absolute", outside],
    ["through a link", at("escape.txt")]
  ])("refuses a path out of the repository, %s", async (_how, file) => {
    const { opener, calls } = setUp({ files: fakeFiles({ [at("escape.txt")]: outside }) });

    await expect(opener.openFile(file)).rejects.toThrow("not in the repository");
    expect(calls).toEqual([]);
  });

  it("rejects a file that is not there", async () => {
    const { opener, calls } = setUp({ files: fakeFiles({}, {}, [at("gone.txt")]) });

    await expect(opener.openFile(at("gone.txt"))).rejects.toThrow("ENOENT");
    expect(calls).toEqual([]);
  });
});

describe("the desktop Opener", () => {
  it("opens web addresses in the browser, as parsed, and nothing else", async () => {
    const { opener, calls, logged } = setUp();

    opener.openExternalUrl("https://example.com/issues/1");
    opener.openExternalUrl("HTTPS://Example.com/a b");
    opener.openExternalUrl("file:///etc/passwd");
    opener.openExternalUrl("ms-settings:privacy");
    opener.openExternalUrl("javascript:alert(1)");

    expect(calls).toEqual([
      ["openExternal", "https://example.com/issues/1"],
      ["openExternal", "https://example.com/a%20b"]
    ]);
    expect(logged).toEqual([
      "opener: not opening file:///etc/passwd: not a web address",
      "opener: not opening ms-settings:privacy: not a web address",
      "opener: not opening javascript:alert(1): not a web address"
    ]);
  });

  it("starts the system's terminal in the folder, titled as asked", async () => {
    const { opener, calls } = setUp();

    opener.openTerminal(REPO, "GING: repo");
    await settled();

    expect(calls).toEqual([["openTerminal", REPO, "GING: repo"]]);
  });

  it("starts no terminal outside its Tab's repository", async () => {
    const { opener, calls, logged } = setUp();

    opener.openTerminal(path.resolve("/work/other"), "GING: other");
    await settled();

    expect(calls).toEqual([
      ["showError", "desktop.cannotOpenTerminal Error: not in the repository"]
    ]);
    expect(logged).toEqual([expect.stringContaining("ERROR: opener: could not open a terminal")]);
  });

  it("says so in an error when no terminal could be started", async () => {
    const { opener, calls, logged } = setUp({
      openTerminal: async () => {
        throw new Error("spawn xterm ENOENT");
      }
    });

    opener.openTerminal("/work/repo", "GING: repo");
    await settled();

    expect(calls.at(-1)).toEqual([
      "showError",
      "desktop.cannotOpenTerminal Error: spawn xterm ENOENT"
    ]);
    expect(logged).toEqual([expect.stringContaining("ERROR: opener: could not open a terminal")]);
  });
});

// Which way a conflicted file opens (#411): the merge tool the user
// configured for git when there is one (#410), the built-in merge editor
// otherwise, and why neither when the editor cannot take the file. The
// conflict banner's file name and the working tree panel's button ask
// `openMergeEditor`; their "the other one" asks `openConflict` with a way.
describe("the desktop Opener's conflicted files (#411)", () => {
  it("hands the file to the merge tool configured for git, reading nothing of it", async () => {
    const { opener, calls, logged } = setUp({ mergeToolConfigured: "meld" });

    opener.openMergeEditor(REPO, "dir/a b.txt");
    await settled();

    expect(calls).toEqual([["mergeTool", "dir/a b.txt"]]);
    expect(logged).toEqual([]);
  });

  it("opens the merge editor when no merge tool is configured and the editor takes the file", async () => {
    const { opener, calls } = setUp();

    opener.openMergeEditor(REPO, "dir/a b.txt");
    await settled();

    expect(calls).toEqual([
      ["unmergeable", "dir/a b.txt"],
      ["showMerge", "dir/a b.txt"]
    ]);
  });

  it.each([
    ["binary", "mergeEditor.unmergeable.binary"],
    ["deleted", "mergeEditor.unmergeable.deleted"],
    ["tooLarge", "mergeEditor.unmergeable.tooLarge"]
  ] as const)(
    "says why a %s file opens in neither, and how to set a merge tool, when none is configured",
    async (reason, key) => {
      const { opener, calls } = setUp({ unmergeable: async () => reason });

      opener.openMergeEditor(REPO, "a.bin");
      await settled();

      expect(calls).toEqual([
        ["unmergeable", "a.bin"],
        ["showError", `mergeEditor.cannotOpen ${key} a.bin mergeEditor.setUpMergeTool`]
      ]);
    }
  );

  it("says a file no longer in conflict has none to resolve, opening nothing", async () => {
    const { opener, calls } = setUp({ unmergeable: async () => "notConflicted" });

    opener.openMergeEditor(REPO, "a.txt");
    await settled();

    expect(calls).toEqual([
      ["unmergeable", "a.txt"],
      ["showInformation", "mergeTool.notConflicted a.txt"]
    ]);
  });

  it("opens the merge editor when asked for it, a merge tool configured or not", async () => {
    const { opener, calls } = setUp({ mergeToolConfigured: "meld" });

    await opener.openConflict("a.txt", "mergeEditor");

    expect(calls).toEqual([
      ["unmergeable", "a.txt"],
      ["showMerge", "a.txt"]
    ]);
  });

  it("says why the merge editor cannot take a file asked of it, pointing at the merge tool configured", async () => {
    const { opener, calls } = setUp({
      mergeToolConfigured: "meld",
      unmergeable: async () => "binary"
    });

    await opener.openConflict("a.bin", "mergeEditor");

    expect(calls).toEqual([
      ["unmergeable", "a.bin"],
      [
        "showError",
        "mergeEditor.cannotOpen mergeEditor.unmergeable.binary a.bin mergeEditor.useMergeTool"
      ]
    ]);
  });

  it("hands the file to the merge tool when asked for it, which says itself when none is configured", async () => {
    const { opener, calls } = setUp();

    await opener.openConflict("a.txt", "mergeTool");

    expect(calls).toEqual([["mergeTool", "a.txt"]]);
  });

  it("says, and logs, what kept the merge editor from opening", async () => {
    const { opener, calls, logged } = setUp({
      unmergeable: async () => {
        throw new Error("git ls-files failed");
      }
    });

    await opener.openConflict("a.txt");

    expect(calls.at(-1)).toEqual(["showError", "mergeEditor.failed Error: git ls-files failed"]);
    expect(logged).toEqual([
      expect.stringContaining("ERROR: opener: could not open a.txt to merge it")
    ]);
  });

  it("logs a merge editor the Tab's page is gone for", async () => {
    const { opener, calls, logged } = setUp({ showMerge: async () => false });

    await opener.openConflict("a.txt");

    expect(calls.at(-1)).toEqual(["showMerge", "a.txt"]);
    expect(logged).toEqual([
      expect.stringContaining("opener: the merge editor did not open on a.txt")
    ]);
  });
});

describe("the desktop Opener's diffs (#404)", () => {
  const change = {
    repo: REPO,
    commitHash: "abc1234def",
    oldFilePath: "old/a.txt",
    newFilePath: "src/a.txt",
    type: "R" as const
  };

  it("openCommitDiff shows the commit's change in the diff viewer, as VS Code titles it", async () => {
    const { opener, calls } = setUp();

    await expect(opener.openCommitDiff(change)).resolves.toBe(true);

    expect(calls).toEqual([
      [
        "showDiff",
        {
          title: "a.txt (abc1234d^ ↔ abc1234d)",
          original: { revision: { repo: REPO, filePath: "old/a.txt", commit: "abc1234def^" } },
          modified: { revision: { repo: REPO, filePath: "src/a.txt", commit: "abc1234def" } }
        }
      ]
    ]);
  });

  it("openCommitDiff names an added file's side as the commit it was added in", async () => {
    const { opener, calls } = setUp();

    await opener.openCommitDiff({ ...change, type: "A" });

    expect((calls[0][1] as DiffRequest).title).toBe("a.txt (diff.addedIn abc1234d)");
  });

  it("openCommitDiff reveals the line asked for, counted from 1", async () => {
    const { opener, calls } = setUp();

    await opener.openCommitDiff({ ...change, revealLine: 12 });

    expect((calls[0][1] as DiffRequest).revealLine).toBe(12);
  });

  it("openCommitDiff reads a stash's untracked file from where the stash keeps it", async () => {
    const { opener, calls } = setUp();

    await opener.openCommitDiff({ ...change, type: "A", origin: "untracked" });

    expect((calls[0][1] as DiffRequest).modified).toEqual({
      revision: { repo: REPO, filePath: "src/a.txt", commit: "abc1234def^3" }
    });
  });

  it("openCommitDiff answers false, saying why in the log, when the diff could not be shown", async () => {
    const gone = setUp({ showDiff: async () => false });
    await expect(gone.opener.openCommitDiff(change)).resolves.toBe(false);

    const unreadable = setUp({
      showDiff: async () => {
        throw new Error("EISDIR");
      }
    });
    await expect(unreadable.opener.openCommitDiff(change)).resolves.toBe(false);
    expect(unreadable.logged).toEqual([
      "ERROR: opener: could not show a diff of src/a.txt: Error: EISDIR"
    ]);
  });

  it("diffWithWorking shows the revision against the working tree's file", async () => {
    const { opener, calls } = setUp();
    const left = { repo: REPO, filePath: "a.txt", commit: "abc1234def" };

    await expect(
      opener.diffWithWorking(left, `${REPO}/src/a.txt`, "a.txt (abc1234 ↔ Working Tree)")
    ).resolves.toBeUndefined();

    expect(calls).toEqual([
      [
        "showDiff",
        {
          title: "a.txt (abc1234 ↔ Working Tree)",
          original: { revision: left },
          modified: { workingFile: at("src", "a.txt"), repo: REPO }
        }
      ]
    ]);
  });

  it("diffWithWorking reads no file outside the Tab's repository", async () => {
    const { opener, calls } = setUp();
    const left = { repo: REPO, filePath: "a.txt", commit: "abc" };

    await expect(opener.diffWithWorking(left, `${REPO}/../secret.txt`, "t")).rejects.toThrow(
      "not in the repository"
    );
    expect(calls).toEqual([]);
  });

  it("diffWithWorking rejects when the diff could not be shown", async () => {
    const left = { repo: REPO, filePath: "a.txt", commit: "abc" };

    await expect(
      setUp({ showDiff: async () => false }).opener.diffWithWorking(left, at("a.txt"), "t")
    ).rejects.toThrow();
    await expect(
      setUp({
        showDiff: async () => {
          throw new Error("EISDIR");
        }
      }).opener.diffWithWorking(left, at("a.txt"), "t")
    ).rejects.toThrow("EISDIR");
  });
});

describe("the desktop Opener's file at a revision (#405)", () => {
  const file = { repo: REPO, filePath: "src/a.txt", commit: "abc1234def" };

  it("openFileAtRevision shows the file read-only, titled by its name and the commit", async () => {
    const { opener, calls, logged } = setUp();

    await expect(opener.openFileAtRevision(file)).resolves.toBeUndefined();

    expect(calls).toEqual([["showFile", { title: "a.txt (abc1234d)", file: { revision: file } }]]);
    expect(logged).toEqual([]);
  });

  it("openFileAtRevision names a stash's untracked file by the stash, not its third parent", async () => {
    const { opener, calls } = setUp();

    await opener.openFileAtRevision({ ...file, commit: "abc1234def^3" });

    expect(calls).toEqual([
      [
        "showFile",
        {
          title: "a.txt (abc1234d)",
          file: { revision: { ...file, commit: "abc1234def^3" } }
        }
      ]
    ]);
  });

  it("openFileAtRevision keeps any other parent in the title: it is not the named commit", async () => {
    const { opener, calls } = setUp();
    const full = "abc1234def5678901234567890123456789abcde";

    await opener.openFileAtRevision({ ...file, commit: `${full}^` });
    await opener.openFileAtRevision({ ...file, commit: `${full}^2` });
    await opener.openFileAtRevision({ ...file, commit: ":0" });

    expect(calls.map(([, request]) => (request as FileRequest).title)).toEqual([
      "a.txt (abc1234d^)",
      "a.txt (abc1234d^2)",
      "a.txt (:0)"
    ]);
  });

  it("openFileAtRevision rejects, saying why in the log, when the file could not be shown", async () => {
    const gone = setUp({ showFile: async () => false });
    await expect(gone.opener.openFileAtRevision(file)).rejects.toThrow("the Tab's page is gone");
    expect(gone.logged).toEqual([expect.stringMatching(/^ERROR: opener: not opening src\/a\.txt/)]);

    const refused = setUp({
      showFile: async () => {
        throw new Error("--output=x is not a revision a diff reads");
      }
    });
    await expect(refused.opener.openFileAtRevision(file)).rejects.toThrow(
      "is not a revision a diff reads"
    );
    expect(refused.logged).toEqual([
      "ERROR: opener: could not show src/a.txt at abc1234def: Error: --output=x is not a revision a diff reads"
    ]);
    // The graph says it could not open it: nothing more is said here.
    expect(refused.calls.filter(([what]) => what === "showError")).toEqual([]);
  });
});

describe("opensDirectly", () => {
  it("opens only the types it lists, on every platform", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      for (const file of ["a.txt", "b.md", "c.png", "d.json", "e.ts", "f.pdf"]) {
        expect(opensDirectly(file, platform, {}, 0o644), `${platform} ${file}`).toBe(true);
      }
      for (const file of ["a.exe", "b.sh", "c.js", "d.py", "e.html", "f.svg", "README", ".env"]) {
        expect(opensDirectly(file, platform, {}, 0o644), `${platform} ${file}`).toBe(false);
      }
    }
  });

  it("opens nothing Windows' PATHEXT makes a program, a listed type included", () => {
    expect(opensDirectly("a.txt", "win32", { PATHEXT: ".EXE;.TXT" }, 0)).toBe(false);
    expect(opensDirectly("a.txt", "win32", { PathExt: ".EXE;.TXT" }, 0)).toBe(false);
    expect(opensDirectly("a.md", "win32", { PATHEXT: ".EXE;.TXT" }, 0)).toBe(true);
  });

  it("opens no executable file outside Windows", () => {
    expect(opensDirectly("a.txt", "darwin", {}, 0o744)).toBe(false);
    expect(opensDirectly("a.txt", "linux", {}, 0o701)).toBe(false);
    // Windows has no such bits to read.
    expect(opensDirectly("a.txt", "win32", {}, 0o777)).toBe(true);
  });

  it("strips a Windows name's trailing dots and spaces before reading its type", () => {
    expect(opensDirectly("a.bat.", "win32", {}, 0)).toBe(false);
    expect(opensDirectly("a.txt. ", "win32", {}, 0)).toBe(true);
  });
});
