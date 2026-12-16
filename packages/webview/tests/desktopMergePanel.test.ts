import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LineRange, MergeBlock } from "@ging/shared/backend/types";
import { createDiffPanel, type SaveMergeRequest } from "@ging/webview/desktop/diff/diffPanel";
import type {
  MergeEditorStrings,
  SaveMergeAnswer,
  ShowMergeMessage
} from "@ging/webview/desktop/diff/protocol";
import type {
  EditorFactory,
  MergeConflictState,
  MergeSide,
  MergeViewer,
  MergeViewerOptions,
  ResultEdit
} from "@ging/webview/desktop/editors";

// The merge editor (#707) in the panel over the graph, with an editor that
// keeps the result as plain text and records what it is asked to draw:
// Monaco itself is the Electron E2E's (apps/desktop/e2e/mergeEditor.spec.ts).

type FakeMergeViewer = MergeViewer & {
  options: MergeViewerOptions;
  /** Each drawing of the conflicts it was asked for, the last last. */
  drawn: MergeConflictState[][];
  disposed: boolean;
  /** The user ticks or clears a box. */
  tick(index: number, side: MergeSide, taken: boolean): void;
  /** The user types `text` in place of the result from `start` to `end`. */
  type(edit: ResultEdit): void;
};

/** `text`'s lines, each with its line break. */
const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Where line `line`, column `column` (both from 1) is in `text`. */
function offsetOf(text: string, line: number, column: number): number {
  const lines = linesOf(text);
  if (line > lines.length) return text.length;
  return lines.slice(0, line - 1).reduce((sum, l) => sum + l.length, 0) + column - 1;
}

function fakeEditors() {
  const made: FakeMergeViewer[] = [];
  const editors: EditorFactory = {
    createDiffViewer: () => Promise.reject(new Error("not asked")),
    createFileViewer: () => Promise.reject(new Error("not asked")),
    createMergeViewer: async (container, options) => {
      let text = options.result;
      const viewer: FakeMergeViewer = {
        options,
        drawn: [],
        disposed: false,
        result: () => text,
        replace: (lines: LineRange, replacement: string) => {
          const from = offsetOf(text, lines.start, 1);
          const to = offsetOf(text, lines.start + lines.count, 1);
          text = text.slice(0, from) + replacement + text.slice(to);
        },
        setConflicts: (states) => viewer.drawn.push(states),
        setTheme: () => {},
        focus: () => {
          const input = document.createElement("textarea");
          container.append(input);
          input.focus();
        },
        dispose: () => {
          viewer.disposed = true;
        },
        tick: (index, side, taken) => options.accept(index, side, taken),
        type: (edit) => {
          const from = offsetOf(text, edit.start.line, edit.start.column);
          const to = offsetOf(text, edit.end.line, edit.end.column);
          text = text.slice(0, from) + edit.text + text.slice(to);
          options.edited([edit]);
        }
      };
      made.push(viewer);
      return viewer;
    }
  };
  return { editors, made };
}

const STRINGS: MergeEditorStrings = {
  ours: "Current",
  theirs: "Incoming",
  result: "Result",
  acceptOurs: "Accept Current",
  acceptTheirs: "Accept Incoming",
  acceptName: "{0}: conflict {1} of {2}",
  edited: "Edited by hand",
  unresolved: "Unresolved",
  keyboard: "Use the context menu",
  remainingNone: "No conflicts left",
  remainingOne: "1 conflict left",
  remainingMany: "{0} conflicts left",
  save: "Save and Mark Resolved",
  cancel: "Cancel",
  discardQuestion: "Discard your changes to file.txt?",
  discard: "Discard Changes",
  notConflicted: "file.txt is no longer in conflict.",
  stagesChanged: "file.txt's conflict changed.",
  stillConflicted: "file.txt is still in conflict.",
  saveFailed: "Could not save: {0}",
  cannotShow: "No merge editor",
  unplaced: "file.txt was changed elsewhere too"
};

/** Two conflicts between three merged lines: one line a side, then one line
 *  of ours against two of theirs. */
const BLOCKS: MergeBlock[] = [
  { kind: "merged", text: "a\n" },
  {
    kind: "conflict",
    ours: "O1\n",
    base: "b\n",
    theirs: "T1\n",
    oursLines: { start: 2, count: 1 },
    theirsLines: { start: 2, count: 1 }
  },
  { kind: "merged", text: "c\n" },
  {
    kind: "conflict",
    ours: "O2\n",
    base: "d\n",
    theirs: "T2a\nT2b\n",
    oursLines: { start: 4, count: 1 },
    theirsLines: { start: 4, count: 2 }
  },
  { kind: "merged", text: "e\n" }
];

const STAGES = { base: "1".repeat(40), ours: "2".repeat(40), theirs: "3".repeat(40) };

const lines = (...each: string[]) => each.map((line) => `${line}\n`).join("");
const unresolved = (ours: string[], theirs: string[]) =>
  lines("<<<<<<< ours", ...ours, "=======", ...theirs, ">>>>>>> theirs");

/** The working tree's file as the merge opens: both conflicts unresolved. */
const INITIAL =
  lines("a") + unresolved(["O1"], ["T1"]) + lines("c") + unresolved(["O2"], ["T2a", "T2b"]) + "e\n";

const message = (overrides: Partial<ShowMergeMessage> = {}): ShowMergeMessage => ({
  command: "showMerge",
  title: "Merging file.txt",
  repo: "/repo",
  path: "file.txt",
  base: "a\nb\nc\nd\ne\n",
  ours: "a\nO1\nc\nO2\ne\n",
  theirs: "a\nT1\nc\nT2a\nT2b\ne\n",
  working: INITIAL,
  blocks: BLOCKS,
  stages: STAGES,
  strings: STRINGS,
  ...overrides
});

function setUp() {
  const { editors, made } = fakeEditors();
  const saved: SaveMergeRequest[] = [];
  const told: string[] = [];
  /** Each question asked, with the way to answer yes to it. */
  const asked: { question: string; action: string; yes: () => void }[] = [];
  const merges = createDiffPanel(editors, {
    storage: null,
    merge: {
      save: (request) => saved.push(request),
      confirm: (question, action, yes) => asked.push({ question, action, yes }),
      tell: (said) => told.push(said)
    }
  });
  return { merges, made, saved, told, asked };
}

const panel = () => document.getElementById("diffViewer")!;
const remaining = () => panel().querySelector(".diffViewerRemaining")!.textContent;
const button = (name: "diffViewerSave" | "diffViewerCancel") =>
  panel().querySelector<HTMLButtonElement>(`.${name}`)!;
const escape = () => {
  const target = document.activeElement ?? panel();
  for (const type of ["keydown", "keyup"] as const) {
    target.dispatchEvent(
      new KeyboardEvent(type, { key: "Escape", bubbles: true, cancelable: true })
    );
  }
};

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.className = "vscode-dark";
  document.body.innerHTML = '<button id="banner">file.txt</button>';
});
afterEach(() => vi.restoreAllMocks());

describe("the merge editor", () => {
  it("shows the conflict over the graph: the three sides, and the merge as the result with every conflict unresolved", async () => {
    const { merges, made } = setUp();

    await merges.showMerge(message());

    expect(panel().hidden).toBe(false);
    expect(panel().querySelector(".diffViewerTitle")!.textContent).toBe("Merging file.txt");
    const { options } = made[0];
    expect(options).toMatchObject({
      path: "file.txt",
      base: "a\nb\nc\nd\ne\n",
      ours: "a\nO1\nc\nO2\ne\n",
      theirs: "a\nT1\nc\nT2a\nT2b\ne\n",
      result: INITIAL,
      conflicts: [
        { ours: { start: 2, count: 1 }, theirs: { start: 2, count: 1 } },
        { ours: { start: 4, count: 1 }, theirs: { start: 4, count: 2 } }
      ]
    });
    expect(options.words.names).toEqual({
      ours: ["Accept Current: conflict 1 of 2", "Accept Current: conflict 2 of 2"],
      theirs: ["Accept Incoming: conflict 1 of 2", "Accept Incoming: conflict 2 of 2"]
    });
    // Each conflict drawn unresolved, at its lines in the result.
    expect(made[0].drawn.at(-1)).toEqual([
      {
        ours: false,
        theirs: false,
        edited: false,
        unresolved: true,
        result: { start: 2, count: 5 }
      },
      {
        ours: false,
        theirs: false,
        edited: false,
        unresolved: true,
        result: { start: 8, count: 6 }
      }
    ]);
    expect(button("diffViewerSave").hidden).toBe(false);
    expect(button("diffViewerSave").textContent).toBe("Save and Mark Resolved");
    expect(button("diffViewerCancel").textContent).toBe("Cancel");
  });

  it("puts one side's lines in the result when only that side is ticked", async () => {
    const { merges, made } = setUp();
    await merges.showMerge(message());
    const viewer = made[0];

    viewer.tick(0, "theirs", true);
    viewer.tick(1, "ours", true);

    expect(viewer.result()).toBe(lines("a", "T1", "c", "O2", "e"));
  });

  it("puts ours, then theirs, in the result when both sides are ticked", async () => {
    const { merges, made } = setUp();
    await merges.showMerge(message());
    const viewer = made[0];

    // Theirs ticked first: ours still comes first.
    viewer.tick(1, "theirs", true);
    viewer.tick(1, "ours", true);

    expect(viewer.result()).toBe(
      lines("a") + unresolved(["O1"], ["T1"]) + lines("c", "O2", "T2a", "T2b", "e")
    );
    expect(viewer.drawn.at(-1)![1]).toEqual({
      ours: true,
      theirs: true,
      edited: false,
      unresolved: false,
      result: { start: 8, count: 3 }
    });
  });

  it("leaves a conflict unresolved, with its markers, when neither side is ticked", async () => {
    const { merges, made } = setUp();
    await merges.showMerge(message());
    const viewer = made[0];

    viewer.tick(0, "ours", true);
    viewer.tick(1, "theirs", true);
    viewer.tick(0, "ours", false);

    expect(viewer.result()).toBe(
      lines("a") + unresolved(["O1"], ["T1"]) + lines("c", "T2a", "T2b", "e")
    );
    expect(viewer.drawn.at(-1)!.map((c) => c.unresolved)).toEqual([true, false]);
  });

  it("turns a conflict's boxes off once its lines are edited by hand, and keeps the edit", async () => {
    const { merges, made } = setUp();
    await merges.showMerge(message());
    const viewer = made[0];
    viewer.tick(0, "ours", true);
    expect(viewer.result()).toBe(
      lines("a", "O1", "c") + unresolved(["O2"], ["T2a", "T2b"]) + "e\n"
    );

    // "O1" on line 2 made "O1!", and a line added under it.
    viewer.type({ start: { line: 2, column: 3 }, end: { line: 2, column: 3 }, text: "!\nmine" });

    const drawn = viewer.drawn.at(-1)!;
    expect(drawn[0]).toMatchObject({ edited: true, unresolved: false });
    // The second conflict moved down with the line added.
    expect(drawn[1]).toMatchObject({ edited: false, result: { start: 5, count: 6 } });
    // Its boxes write over it no more.
    viewer.tick(0, "theirs", true);
    expect(viewer.result()).toBe(
      lines("a", "O1!", "mine", "c") + unresolved(["O2"], ["T2a", "T2b"]) + "e\n"
    );
    // The other's still do, at its new place.
    viewer.tick(1, "theirs", true);
    expect(viewer.result()).toBe(lines("a", "O1!", "mine", "c", "T2a", "T2b", "e"));
  });

  it("leaves a conflict as it is when the line just below it is typed at", async () => {
    const { merges, made } = setUp();
    await merges.showMerge(message());
    const viewer = made[0];

    // The first conflict takes lines 2 to 6; "c" is line 7.
    viewer.type({ start: { line: 7, column: 1 }, end: { line: 7, column: 1 }, text: "x" });

    expect(viewer.drawn.at(-1)![0]).toMatchObject({ edited: false, unresolved: true });
    viewer.tick(0, "ours", true);
    expect(viewer.result()).toBe(
      lines("a", "O1", "xc") + unresolved(["O2"], ["T2a", "T2b"]) + "e\n"
    );
  });

  it("counts the conflicts left unresolved in its bar", async () => {
    const { merges, made } = setUp();
    await merges.showMerge(message());
    const viewer = made[0];
    expect(remaining()).toBe("2 conflicts left");

    viewer.tick(0, "ours", true);
    expect(remaining()).toBe("1 conflict left");

    // Edited by hand is resolved by hand.
    viewer.type({ start: { line: 4, column: 1 }, end: { line: 4, column: 1 }, text: "x" });
    expect(remaining()).toBe("No conflicts left");

    // An edit to the merged lines alone resolves nothing.
    viewer.tick(0, "ours", false);
    viewer.type({ start: { line: 1, column: 2 }, end: { line: 1, column: 2 }, text: "z" });
    expect(remaining()).toBe("1 conflict left");
  });

  it("asks before Escape throws away changes not saved, and closes only when told to", async () => {
    const { merges, made, asked } = setUp();
    document.getElementById("banner")!.focus();
    await merges.showMerge(message());
    made[0].tick(0, "theirs", true);

    escape();

    expect(asked).toEqual([
      {
        question: "Discard your changes to file.txt?",
        action: "Discard Changes",
        yes: expect.any(Function)
      }
    ]);
    expect(panel().hidden).toBe(false);
    expect(made[0].disposed).toBe(false);

    asked[0].yes();
    expect(panel().hidden).toBe(true);
    expect(made[0].disposed).toBe(true);
    expect(document.activeElement).toBe(document.getElementById("banner"));
  });

  it("closes at once on Escape, or Cancel, with nothing changed — or changed back", async () => {
    const { merges, made, asked } = setUp();
    await merges.showMerge(message());

    escape();
    expect(panel().hidden).toBe(true);

    await merges.showMerge(message());
    made[1].tick(0, "theirs", true);
    made[1].tick(0, "theirs", false);
    button("diffViewerCancel").click();

    expect(panel().hidden).toBe(true);
    expect(asked).toEqual([]);
  });

  it("asks before Cancel, or another view, throws away changes not saved", async () => {
    const { merges, made, asked } = setUp();
    await merges.showMerge(message());
    made[0].tick(1, "ours", true);

    button("diffViewerCancel").click();
    await merges.showMerge(message({ title: "Merging other.txt" }));

    expect(asked).toHaveLength(2);
    expect(panel().hidden).toBe(false);
    expect(made).toHaveLength(1);

    asked[1].yes();
    await vi.waitFor(() => expect(made).toHaveLength(2));
    expect(made[0].disposed).toBe(true);
    expect(panel().querySelector(".diffViewerTitle")!.textContent).toBe("Merging other.txt");
    // The first question was about the merge no longer shown.
    asked[0].yes();
    expect(panel().hidden).toBe(false);
  });

  it("saves the result as the graph's own action, naming the stages it read, and closes once saved", async () => {
    const { merges, made, saved } = setUp();
    await merges.showMerge(message());
    made[0].tick(0, "ours", true);
    made[0].tick(1, "theirs", true);

    button("diffViewerSave").click();
    // One save at a time.
    button("diffViewerSave").click();

    expect(saved).toEqual([
      {
        command: "saveMergeResult",
        repo: "/repo",
        filePath: "file.txt",
        text: lines("a", "O1", "c", "T2a", "T2b", "e"),
        expectedStages: STAGES
      }
    ]);
    expect(panel().getAttribute("aria-busy")).toBe("true");

    merges.mergeSaved({ command: "saveMergeResult", status: null, saveMergeFailure: null });
    expect(panel().hidden).toBe(true);
    expect(made[0].disposed).toBe(true);
  });

  it.each(["notConflicted", "stagesChanged", "stillConflicted"] as const)(
    "says why a save was refused (%s) once it has closed",
    async (failure) => {
      const { merges, made, told } = setUp();
      await merges.showMerge(message());
      made[0].tick(0, "ours", true);
      button("diffViewerSave").click();

      merges.mergeSaved({ command: "saveMergeResult", status: null, saveMergeFailure: failure });

      expect(panel().hidden).toBe(true);
      expect(made[0].disposed).toBe(true);
      expect(told).toEqual([STRINGS[failure]]);
    }
  );

  it("stays open, the result kept, when git fails the save or the user declines it", async () => {
    const { merges, made, saved } = setUp();
    await merges.showMerge(message());
    made[0].tick(0, "ours", true);
    const error = panel().querySelector<HTMLElement>(".diffViewerError")!;

    button("diffViewerSave").click();
    const failed: SaveMergeAnswer = {
      command: "saveMergeResult",
      status: "fatal: index.lock exists",
      saveMergeFailure: null
    };
    merges.mergeSaved(failed);

    expect(panel().hidden).toBe(false);
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe("Could not save: fatal: index.lock exists");
    expect(panel().hasAttribute("aria-busy")).toBe(false);

    // Asked about the markers left, and declined: saved again later.
    button("diffViewerSave").click();
    merges.mergeDeclined({ command: "mergeSaveDeclined", path: "file.txt" });
    expect(panel().hidden).toBe(false);
    expect(button("diffViewerSave").disabled).toBe(false);
    button("diffViewerSave").click();
    expect(saved).toHaveLength(3);
  });

  it("writes nothing with a box while its save is under way: the box goes back", async () => {
    const { merges, made, saved } = setUp();
    await merges.showMerge(message());
    const viewer = made[0];
    viewer.tick(0, "ours", true);
    button("diffViewerSave").click();
    const sent = viewer.result();

    viewer.tick(1, "theirs", true);

    expect(viewer.result()).toBe(sent);
    expect(saved[0].text).toBe(sent);
    expect(viewer.drawn.at(-1)![1]).toMatchObject({ theirs: false, unresolved: true });
  });

  it("shows no merge editor without a way to save it", async () => {
    const { editors, made } = fakeEditors();
    const merges = createDiffPanel(editors, { storage: null });

    await merges.showMerge(message());

    expect(made).toEqual([]);
    expect(document.getElementById("diffViewer")).toBeNull();
  });
});

describe("the merge editor's result, started from the working tree's file (#707's review, F2)", () => {
  it("keeps a conflict already resolved by hand, its boxes off: ticking one does not write over it", async () => {
    const { merges, made, saved } = setUp();
    const working = lines("a", "mine, by hand", "c") + unresolved(["O2"], ["T2a", "T2b"]) + "e\n";
    await merges.showMerge(message({ working }));
    const viewer = made[0];

    expect(viewer.options.result).toBe(working);
    expect(viewer.drawn.at(-1)).toEqual([
      {
        ours: false,
        theirs: false,
        edited: true,
        unresolved: false,
        result: { start: 2, count: 1 }
      },
      {
        ours: false,
        theirs: false,
        edited: false,
        unresolved: true,
        result: { start: 4, count: 6 }
      }
    ]);
    expect(remaining()).toBe("1 conflict left");

    viewer.tick(0, "theirs", true);
    viewer.tick(1, "ours", true);
    button("diffViewerSave").click();

    expect(saved[0].text).toBe(lines("a", "mine, by hand", "c", "O2", "e"));
  });

  it("reads git's own markers, of any label and with the base between them, as a conflict left unresolved", async () => {
    const { merges, made } = setUp();
    const working =
      lines("a", "<<<<<<< HEAD", "O1", "||||||| merged common ancestors", "b", "=======", "T1") +
      lines(
        ">>>>>>> feature",
        "c",
        "<<<<<<< HEAD",
        "O2",
        "=======",
        "T2a",
        "T2b",
        ">>>>>>> feature"
      ) +
      "e\n";
    await merges.showMerge(message({ working }));
    const viewer = made[0];

    expect(viewer.drawn.at(-1)!.map((c) => [c.unresolved, c.result])).toEqual([
      [true, { start: 2, count: 7 }],
      [true, { start: 10, count: 6 }]
    ]);
    viewer.tick(0, "theirs", true);
    viewer.tick(1, "ours", true);
    expect(viewer.result()).toBe(lines("a", "T1", "c", "O2", "e"));
  });

  it("shows a conflict already resolved as one side — by git's rerere, say — with that side ticked", async () => {
    const { merges, made } = setUp();
    await merges.showMerge(message({ working: lines("a", "T1", "c", "O2", "T2a", "T2b", "e") }));

    expect(made[0].drawn.at(-1)!.map((c) => [c.ours, c.theirs, c.edited])).toEqual([
      [false, true, false],
      [true, true, false]
    ]);
    expect(remaining()).toBe("No conflicts left");
    // Its box still works: back to the conflict.
    made[0].tick(0, "theirs", false);
    expect(made[0].result()).toBe(
      lines("a") + unresolved(["O1"], ["T1"]) + lines("c", "O2", "T2a", "T2b", "e")
    );
  });

  it("shows a file changed beyond its conflicts as it is, says so, and turns every box off", async () => {
    const { merges, made } = setUp();
    const working = lines("A changed by hand") + INITIAL.slice(2);
    await merges.showMerge(message({ working }));
    const viewer = made[0];

    expect(viewer.options.result).toBe(working);
    expect(viewer.drawn.at(-1)!.every((c) => c.edited)).toBe(true);
    const said = panel().querySelector<HTMLElement>(".diffViewerSaid")!;
    expect(said.hidden).toBe(false);
    expect(said.textContent).toBe("file.txt was changed elsewhere too");
    viewer.tick(1, "ours", true);
    expect(viewer.result()).toBe(working);
  });

  it("asks nothing on Escape when the editor changed only how the text it opened was held", async () => {
    const { editors, made } = fakeEditors();
    const normalising: EditorFactory = {
      ...editors,
      // Monaco may write a file's line endings anew as it opens it.
      createMergeViewer: (container, options) =>
        editors.createMergeViewer(container, {
          ...options,
          result: options.result.replaceAll("\r\n", "\n")
        })
    };
    const asked: string[] = [];
    const merges = createDiffPanel(normalising, {
      storage: null,
      merge: { save: () => {}, confirm: (question) => asked.push(question), tell: () => {} }
    });
    await merges.showMerge(message({ working: INITIAL.replaceAll("\n", "\r\n") }));
    expect(made).toHaveLength(1);

    escape();

    expect(asked).toEqual([]);
    expect(panel().hidden).toBe(true);
  });
});
