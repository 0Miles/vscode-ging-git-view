/* The diff viewer (#404): a panel over the graph's area showing the diff the
 * host sent (`ShowDiffMessage`), drawn by the editor `apps/desktop` hands the
 * desktop entry (editors.ts). Two layouts, side by side and inline, switched
 * from its bar and remembered in the page's own storage; closed with its
 * close button or Escape, the keyboard then back where it was before. The
 * same panel shows one file read-only (`ShowFileMessage`, #405), in place of
 * a diff as one diff takes another's: one view over the graph at a time. A
 * file's blame (#409) is toggled from the bar (fileBlame.ts). So does a
 * conflicted file in the merge editor (`ShowMergeMessage`, #707), saved from
 * the bar — and, while its result holds changes not saved, closed or
 * replaced only once the user says to throw them away.
 *
 * It does not take the page over: the graph stays where it is under it, and
 * a dialog the graph raises meanwhile shows over it (diffPanelStyles.ts).
 * The keys pressed in it stay in it — the graph's own shortcuts listen on the
 * document, and an arrow key or Escape meant for the diff must not move the
 * graph's selection or close its Commit Details View. */

import type { RequestMessage } from "@ging/shared/types";
import type {
  DiffLayout,
  DiffViewer,
  EditorFactory,
  FileViewer,
  HunkActions,
  MergeSide,
  MergeViewer,
  ThemeKind
} from "@ging/webview/desktop/editors";

import type { FileBlameHostMessage, FileBlameOffer, FileBlameRequest } from "./blameProtocol";
import { DIFF_PANEL_STYLES } from "./diffPanelStyles";
import { createFileBlameControl } from "./fileBlame";
import { createMergeState } from "./mergeState";
import type {
  DiffHunkRequest,
  MergeSaveDeclinedMessage,
  SaveMergeAnswer,
  ShowDiffMessage,
  ShowFileMessage,
  ShowMergeMessage
} from "./protocol";

/** The merge editor's save (#707): the graph's own action (#703). */
export type SaveMergeRequest = Extract<RequestMessage, { command: "saveMergeResult" }>;

/** Where the layout last chosen is kept: the page's own origin, for this
 *  user, across sessions. A convenience — lost, the viewer opens side by side. */
export const LAYOUT_STORAGE_KEY = "ging.diffViewer.layout";

const LAYOUTS: readonly DiffLayout[] = ["sideBySide", "inline"];

export type DiffPanel = {
  /** Show `message`'s diff, in place of any shown. Rejects when the editor
   *  could not be made, after saying so in the panel. */
  show(message: ShowDiffMessage): Promise<void>;
  /** Show `message`'s file, read-only, in place of any diff or file shown
   *  (#405). Rejects as `show` does. */
  showFile(message: ShowFileMessage): Promise<void>;
  /** The host's answer about the blame of the file shown (#409). */
  blame(message: FileBlameHostMessage): void;
  /** Show `message`'s conflicted file in the merge editor (#707), in place
   *  of any view shown. Rejects as `show` does. */
  showMerge(message: ShowMergeMessage): Promise<void>;
  /** The graph's answer to the merge editor's save. */
  mergeSaved(answer: SaveMergeAnswer): void;
  /** The host's word that the merge editor's save was declined. */
  mergeDeclined(message: MergeSaveDeclinedMessage): void;
  /** Close it, if it is open — at once, whatever it holds. */
  close(): void;
};

function storedLayout(storage: Storage | null): DiffLayout {
  try {
    const value = storage?.getItem(LAYOUT_STORAGE_KEY);
    return LAYOUTS.find((layout) => layout === value) ?? "sideBySide";
  } catch {
    return "sideBySide";
  }
}

function storeLayout(storage: Storage | null, layout: DiffLayout): void {
  try {
    storage?.setItem(LAYOUT_STORAGE_KEY, layout);
  } catch {
    // Not kept: it is only a convenience.
  }
}

function pageStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The page's theme, as the host writes it on `<body>`. */
function themeOf(doc: Document): ThemeKind {
  return doc.body.classList.contains("vscode-light") ? "light" : "dark";
}

/** The merge editor shown (#707): what its bar's Save does, and what is
 *  done with the answer. */
type MergeSession = {
  save(): void;
  saved(answer: SaveMergeAnswer): void;
  declined(): void;
};

/** What the panel shows: a diff's viewer, which has layouts, or a file's. */
type Shown = Pick<FileViewer, "setTheme" | "focus" | "dispose"> &
  Partial<Pick<DiffViewer, "setLayout">>;

/** One thing to show in the panel, whichever kind. */
type Showing = {
  title: string;
  notShown: string | null;
  close: string;
  cannotShow: string;
  /** The layout buttons' words; null for what has no layouts — a file. */
  layouts: { sideBySide: string; inline: string } | null;
  /** A line to say over it (#406); null for none. */
  said: string | null;
  /** Make its viewer in `container`, as the panel is now; `mine` is the
   *  number it is shown as (`generation`). */
  make: (
    container: HTMLElement,
    now: { layout: DiffLayout; theme: ThemeKind },
    mine: number
  ) => Promise<Shown>;
  /** A file's blame, when it can be shown beside it (#409); null for a diff. */
  blame: FileBlameOffer | null;
  /** Its viewer is the one shown now. */
  ready?: () => void;
  /** The merge editor's (#707): its bar's buttons, and what to ask before
   *  it is closed or replaced. */
  merge?: { session: MergeSession; save: string; guard: LeaveGuard };
};

/** Asked before a view is left — closed, or replaced by another — while it
 *  holds what would be lost (`dirty`): `question`, answered `discard`. */
type LeaveGuard = { dirty(): boolean; question: string; discard: string };

const CLOSE_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 8.707l3.646 3.647.708-.707L8.707 8l3.647-3.646-.707-.708L8 7.293 4.354 3.646l-.707.708L7.293 8l-3.646 3.646.707.708L8 8.707z"/></svg>';

export type DiffPanelOptions = {
  /** Where the layout and the blame toggle are remembered; the page's own
   *  storage when not given. */
  storage?: Storage | null;
  /** Ask the host to stage or unstage a hunk (#406). Without it, no diff
   *  offers any. */
  askHunk?: (request: DiffHunkRequest) => void;
  /** Ask the host about the blame of a file shown (#409). Without it, no
   *  file offers its blame. */
  askBlame?: (request: FileBlameRequest) => void;
  /** What the merge editor (#707) needs of the page. Without it, no conflict
   *  is shown in one. */
  merge?: {
    /** Send its save, the graph's `saveMergeResult`. */
    save(request: SaveMergeRequest): void;
    /** Ask `question`, with `action` the answer that goes on: `yes` is called
     *  only when it is chosen. */
    confirm(question: string, action: string, yes: () => void): void;
    /** Say `message` over the graph, once the panel is closed: why a save was
     *  refused. */
    tell(message: string): void;
  };
};

export function createDiffPanel(editors: EditorFactory, options: DiffPanelOptions = {}): DiffPanel {
  const storage = options.storage === undefined ? pageStorage() : options.storage;
  const askBlame = options.askBlame;
  const blame =
    askBlame === undefined
      ? null
      : createFileBlameControl({ post: askBlame, closePanel: () => closePanel(), storage });
  let parts: ReturnType<typeof build> | null = null;
  let viewer: Shown | null = null;
  let layout = storedLayout(storage);
  /** Bumped by every show and close: a viewer that comes after its show was
   *  overtaken is not wanted any more. */
  let generation = 0;
  /** What had the keyboard before the panel opened. */
  let returnFocus: Element | null = null;
  /** Escape went down in the panel, and nothing in it took it: its going up
   *  closes the panel. Closing on the way down would hand the key's going up
   *  to the graph, which closes what is open there on it (`documentKeyup`). */
  let escapeDown = false;
  /** The merge editor shown (#707), and what to ask before leaving it. */
  let mergeSession: MergeSession | null = null;
  let guard: LeaveGuard | null = null;

  function build() {
    const style = document.createElement("style");
    style.textContent = DIFF_PANEL_STYLES;
    document.head.append(style);

    const panel = document.createElement("section");
    panel.id = "diffViewer";
    panel.hidden = true;
    panel.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "diffViewerTitle");

    const bar = document.createElement("div");
    bar.className = "diffViewerBar";
    const title = document.createElement("h2");
    title.id = "diffViewerTitle";
    title.className = "diffViewerTitle";
    const layouts = document.createElement("div");
    layouts.className = "diffViewerLayouts";
    layouts.setAttribute("role", "group");
    const layoutButtons = LAYOUTS.map((value) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.layout = value;
      button.addEventListener("click", () => chooseLayout(value));
      return button;
    });
    layouts.append(...layoutButtons);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "diffViewerClose";
    close.innerHTML = CLOSE_ICON;
    close.addEventListener("click", () => requestClose());
    // The merge editor's (#707): how many conflicts are left, its save, and
    // its cancel — the close button's twin, in words.
    const remaining = document.createElement("span");
    remaining.className = "diffViewerRemaining";
    remaining.setAttribute("role", "status");
    remaining.hidden = true;
    const save = document.createElement("button");
    save.type = "button";
    save.className = "diffViewerSave";
    save.hidden = true;
    save.addEventListener("click", () => mergeSession?.save());
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "diffViewerCancel";
    cancel.hidden = true;
    cancel.addEventListener("click", () => requestClose());
    bar.append(title, remaining, layouts, ...(blame?.elements ?? []), save, cancel, close);

    const error = document.createElement("p");
    error.className = "diffViewerError";
    error.setAttribute("role", "alert");
    error.hidden = true;
    const notice = document.createElement("p");
    notice.className = "diffViewerNotice";
    notice.hidden = true;
    // Over the editor: why the diff offers no hunk, or what became of the
    // last one asked for (#406).
    const said = document.createElement("p");
    said.className = "diffViewerSaid";
    said.setAttribute("role", "status");
    said.hidden = true;
    // How the keyboard reaches the hunks (#406), read out with the panel:
    // their buttons sit outside the editor's keyboard order. Not shown.
    const keys = document.createElement("p");
    keys.id = "diffViewerKeys";
    keys.className = "diffViewerKeys";
    const editorArea = document.createElement("div");
    editorArea.className = "diffViewerEditor";
    panel.append(bar, error, notice, said, keys, editorArea);

    panel.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        escapeDown = true;
      }
      e.stopPropagation();
    });
    panel.addEventListener("keyup", (e) => {
      if (e.key === "Escape" && escapeDown) {
        escapeDown = false;
        requestClose();
      }
      e.stopPropagation();
    });

    // The theme changes on <body>'s class, after the colours on <html>.
    new MutationObserver(() => viewer?.setTheme(themeOf(document))).observe(document.body, {
      attributes: true,
      attributeFilter: ["class"]
    });

    document.body.append(panel);
    return {
      panel,
      title,
      remaining,
      layouts,
      layoutButtons,
      save,
      cancel,
      close,
      error,
      notice,
      said,
      keys,
      editorArea
    };
  }

  function showLayout(p: NonNullable<typeof parts>) {
    for (const button of p.layoutButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.layout === layout));
    }
  }

  function chooseLayout(value: DiffLayout) {
    layout = value;
    storeLayout(storage, value);
    if (parts !== null) showLayout(parts);
    viewer?.setLayout?.(value);
  }

  /** Done with the viewer shown. The keyboard is taken out of it first, by
   *  the callers: an editor losing the keyboard reacts to it, and should
   *  still be there to. */
  function disposeViewer() {
    viewer?.dispose();
    viewer = null;
  }

  /** The hunks `message` offers, for the diff shown as `generation` `mine`.
   *  One hunk is asked for at a time: the host answers with the file's diff
   *  shown anew, and a second click on this one would name a hunk of a diff
   *  that is no longer there. */
  function hunkActions(message: ShowDiffMessage, mine: number): HunkActions | undefined {
    const offered = message.hunks;
    const askHunk = options.askHunk;
    if (offered === undefined || askHunk === undefined || offered.hunks.length === 0) {
      return undefined;
    }
    let asked = false;
    return {
      label: offered.label,
      hunks: offered.hunks,
      // Named by the lines on the side the control is on: the modified one.
      names: offered.hunks.map(({ modified }) =>
        offered.name
          .replace("{0}", offered.label)
          .replace("{1}", String(modified.start))
          .replace("{2}", String(modified.start + Math.max(modified.count, 1) - 1))
      ),
      keyboard: offered.keyboard,
      choose: (index) => {
        if (asked || mine !== generation || parts === null) return;
        asked = true;
        // Busy until the diff comes back, as while an editor is made.
        parts.panel.setAttribute("aria-busy", "true");
        askHunk({
          command: "diffHunk",
          path: offered.path,
          area: offered.area,
          token: offered.token,
          hunk: index,
          asked: mine
        });
      }
    };
  }

  /** Go on with `run` — leaving the view shown — once the user says to throw
   *  away what it holds, if it holds any: at once otherwise. */
  function leaving(run: () => void): void {
    const asked = guard;
    if (asked === null || !asked.dirty() || options.merge === undefined) {
      run();
      return;
    }
    options.merge.confirm(asked.question, asked.discard, () => {
      // Only if it is still the view asked about.
      if (guard === asked) run();
    });
  }

  /** Close it, as its close button, its Cancel and Escape do: once the user
   *  says to throw away what the view holds, if it holds any. */
  function requestClose() {
    leaving(closePanel);
  }

  function closePanel() {
    if (parts === null || parts.panel.hidden) return;
    generation++;
    escapeDown = false;
    mergeSession = null;
    guard = null;
    const back = returnFocus;
    returnFocus = null;
    // Back where it was, if that is still in the page; out of the panel
    // otherwise. Before the viewer is done with: see `disposeViewer`.
    if (back instanceof HTMLElement && back.isConnected) back.focus();
    if (parts.panel.contains(document.activeElement))
      (document.activeElement as HTMLElement).blur();
    parts.panel.hidden = true;
    parts.panel.removeAttribute("aria-busy");
    blame?.showing(null);
    disposeViewer();
    parts.editorArea.replaceChildren();
  }

  async function present(showing: Showing): Promise<void> {
    parts ??= build();
    const p = parts;
    const mine = ++generation;
    if (p.panel.hidden) {
      returnFocus = document.activeElement;
      p.panel.hidden = false;
    }
    // The keyboard out of the last viewer before it is done with, and on the
    // panel until the new one has it.
    p.panel.focus();
    // No text, no blame: there are no lines to draw it beside.
    blame?.showing(showing.notShown === null ? showing.blame : null);
    disposeViewer();
    p.title.textContent = showing.title;
    p.title.title = showing.title;
    mergeSession = showing.merge?.session ?? null;
    guard = showing.merge?.guard ?? null;
    p.remaining.hidden = showing.merge === undefined;
    p.remaining.textContent = "";
    p.save.hidden = showing.merge === undefined;
    p.save.disabled = false;
    p.cancel.hidden = showing.merge === undefined;
    if (showing.merge !== undefined) {
      p.save.textContent = showing.merge.save;
      p.cancel.textContent = showing.close;
    }
    p.layouts.hidden = showing.layouts === null;
    if (showing.layouts !== null) {
      p.layoutButtons[0].textContent = showing.layouts.sideBySide;
      p.layoutButtons[1].textContent = showing.layouts.inline;
    }
    p.close.title = showing.close;
    p.close.setAttribute("aria-label", showing.close);
    showLayout(p);
    p.error.hidden = true;
    p.notice.hidden = true;
    p.said.textContent = showing.said ?? "";
    p.said.hidden = showing.said === null;
    // Described anew by a diff that offers hunks (`describeKeys`).
    p.keys.textContent = "";
    p.panel.removeAttribute("aria-describedby");
    p.editorArea.replaceChildren();
    if (showing.notShown !== null) {
      // No text to show: said in one line, and no editor made.
      p.notice.textContent = showing.notShown;
      p.notice.hidden = false;
      p.panel.removeAttribute("aria-busy");
      return;
    }
    // A new element for each: nothing of the last one's editor is left.
    const container = document.createElement("div");
    container.style.position = "absolute";
    container.style.inset = "0";
    p.editorArea.append(container);
    // Until the editor is in it: the first on a page loads the editor's code
    // first, which takes seconds on a slow machine.
    p.panel.setAttribute("aria-busy", "true");

    const asked = { layout, theme: themeOf(document) };
    let made: Shown;
    try {
      made = await showing.make(container, asked, mine);
    } catch (e) {
      // One closed or replaced meanwhile has nobody to tell: no failure of
      // the page's either, as far as the viewer shown now goes.
      if (mine !== generation) return;
      p.panel.removeAttribute("aria-busy");
      p.error.textContent = showing.cannotShow;
      p.error.hidden = false;
      throw e;
    }
    if (mine !== generation) {
      // Closed, or another shown, while this one was being made.
      made.dispose();
      return;
    }
    p.panel.removeAttribute("aria-busy");
    viewer = made;
    // Changed while it was being made (the editor's code loads on the
    // first): what was asked for then is not what is shown now.
    if (asked.layout !== layout) made.setLayout?.(layout);
    if (asked.theme !== themeOf(document)) made.setTheme(themeOf(document));
    showing.ready?.();
    made.focus();
  }

  /** Say how the keyboard reaches the hunks (#406) as the panel's
   *  description: their buttons sit outside the editor's keyboard order. */
  function describeKeys(keyboard: string) {
    if (parts === null) return;
    parts.keys.textContent = keyboard;
    parts.panel.setAttribute("aria-describedby", parts.keys.id);
  }

  /** Present `showing` once the view shown may be left (`leaving`). Settles
   *  when it is shown — at once when the user is asked first. */
  function replace(showing: Showing): Promise<void> {
    if (guard === null || !guard.dirty()) return present(showing);
    leaving(() => void present(showing));
    return Promise.resolve();
  }

  /** The merge editor (#707) for `message`, as `present` shows it. */
  function mergeShowing(
    message: ShowMergeMessage,
    merging: NonNullable<DiffPanelOptions["merge"]>
  ): Showing {
    const words = message.strings;
    // The result starts as the working tree's file (#707's review, F2).
    const state = createMergeState(message.blocks, message.working);
    let made: MergeViewer | null = null;
    /** The result as its editor first held it: Monaco may have changed its
     *  line endings, which is no change of the user's. */
    let opened: string | null = null;
    let mine = -1;
    let saving = false;
    /** Draw each conflict as it is now, and count those left in the bar. */
    const render = () => {
      if (made === null || parts === null || mine !== generation) return;
      made.setConflicts(state.states());
      const left = state.unresolved();
      parts.remaining.textContent =
        left === 0
          ? words.remainingNone
          : left === 1
            ? words.remainingOne
            : words.remainingMany.replace("{0}", String(left));
    };
    /** Its save is answered: busy no more. */
    const settled = () => {
      saving = false;
      if (parts === null) return;
      parts.panel.removeAttribute("aria-busy");
      parts.save.disabled = false;
    };
    const total = state.conflicts.length;
    const names = (side: MergeSide) =>
      state.conflicts.map((_, i) =>
        words.acceptName
          .replace("{0}", side === "ours" ? words.acceptOurs : words.acceptTheirs)
          .replace("{1}", String(i + 1))
          .replace("{2}", String(total))
      );
    return {
      title: message.title,
      notShown: null,
      close: words.cancel,
      cannotShow: words.cannotShow,
      layouts: null,
      said: state.unplaced ? words.unplaced : null,
      blame: null,
      merge: {
        save: words.save,
        guard: {
          dirty: () => made !== null && opened !== null && made.result() !== opened,
          question: words.discardQuestion,
          discard: words.discard
        },
        session: {
          save: () => {
            if (saving || made === null || mine !== generation || parts === null) return;
            saving = true;
            parts.save.disabled = true;
            parts.error.hidden = true;
            // Busy until the graph answers, as while an editor is made.
            parts.panel.setAttribute("aria-busy", "true");
            merging.save({
              command: "saveMergeResult",
              repo: message.repo,
              filePath: message.path,
              text: made.result(),
              expectedStages: message.stages
            });
          },
          saved: (answer) => {
            if (!saving || mine !== generation) return;
            settled();
            const failure = answer.saveMergeFailure;
            if (failure !== null) {
              // Refused, or written but still in conflict: nothing more to do
              // here. Said over the graph, which it refreshed.
              closePanel();
              merging.tell(words[failure]);
            } else if (answer.status !== null) {
              // git failed: the result is still here, to save again.
              if (parts === null) return;
              parts.error.textContent = words.saveFailed.replace("{0}", answer.status);
              parts.error.hidden = false;
            } else {
              closePanel();
            }
          },
          declined: () => {
            if (!saving || mine !== generation) return;
            settled();
            made?.focus();
          }
        }
      },
      make: async (container, { theme }, generationShown) => {
        mine = generationShown;
        describeKeys(words.keyboard);
        made = await editors.createMergeViewer(container, {
          path: message.path,
          base: message.base,
          ours: message.ours,
          theirs: message.theirs,
          result: state.initial,
          conflicts: state.conflicts.map((c) => ({ ours: c.oursLines, theirs: c.theirsLines })),
          theme,
          words: {
            ours: words.ours,
            theirs: words.theirs,
            result: words.result,
            acceptOurs: words.acceptOurs,
            acceptTheirs: words.acceptTheirs,
            edited: words.edited,
            unresolved: words.unresolved,
            keyboard: words.keyboard,
            names: { ours: names("ours"), theirs: names("theirs") }
          },
          accept: (index, side, taken) => {
            if (made === null) return;
            // Not while its save is under way: the box goes back as it was.
            const replaced = saving ? null : state.accept(index, side, taken);
            if (replaced !== null) made.replace(replaced.lines, replaced.text);
            render();
          },
          edited: (edits) => {
            state.edited(edits);
            render();
          }
        });
        opened = made.result();
        return made;
      },
      ready: render
    };
  }

  return {
    show: async (message) => {
      // The answer to a hunk asked of a diff no longer shown — another diff
      // opened, or the viewer closed, meanwhile — is not shown over it.
      if (message.answers !== undefined && message.answers !== generation) return;
      await replace({
        title: message.title,
        notShown: message.notShown,
        close: message.strings.close,
        cannotShow: message.strings.cannotShow,
        layouts: { sideBySide: message.strings.sideBySide, inline: message.strings.inline },
        said: message.said ?? null,
        make: (container, now, mine) => {
          const hunks = hunkActions(message, mine);
          if (hunks !== undefined) describeKeys(hunks.keyboard);
          return editors.createDiffViewer(container, {
            original: message.original,
            modified: message.modified,
            ...now,
            revealLine: message.revealLine,
            ...(hunks !== undefined && { hunks })
          });
        },
        blame: null
      });
    },
    showFile: (message) => {
      // Its blame is offered only to a panel that can ask the host for it.
      const offer = blame === null ? null : (message.blame ?? null);
      let made: FileViewer | null = null;
      return replace({
        title: message.title,
        notShown: message.notShown,
        close: message.strings.close,
        cannotShow: message.strings.cannotShow,
        layouts: null,
        said: null,
        make: async (container, { theme }) => {
          made = await editors.createFileViewer(container, {
            document: message.file,
            theme,
            ...(blame !== null &&
              offer !== null && {
                blame: { events: blame.events, findInGraph: offer.strings.findInGraph }
              })
          });
          return made;
        },
        blame: offer,
        ready: () => {
          if (made !== null) blame?.viewerReady(made);
        }
      });
    },
    blame: (message) => blame?.receive(message),
    showMerge: (message) => {
      // Shown only by a panel that can save it.
      if (options.merge === undefined) return Promise.resolve();
      return replace(mergeShowing(message, options.merge));
    },
    mergeSaved: (answer) => mergeSession?.saved(answer),
    mergeDeclined: () => mergeSession?.declined(),
    close: closePanel
  };
}
