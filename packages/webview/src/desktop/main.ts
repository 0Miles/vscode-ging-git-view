/* The desktop entry: the webview bundle only the desktop host ships
 * (`apps/desktop`, #386). Desktop-only screens and the listener for the
 * desktop host's own messages come in through here and nowhere else
 * (ADR-0031). Today: the graph view with its Branches and Remotes side views
 * (#399), the marker, the host prompt overlay (#390), the settings page
 * (#397), the window's own page — the tab strip (#393) — and a new tab's
 * Welcome page (#501), the working tree panel (#403) — the side views'
 * Changes view — the diff viewer (#404),
 * which shows a file read-only too (#405) with its blame (#409) and a
 * conflicted file in the merge editor (#707), the file history panel
 * (#408), every page's scrollbars (#500), the worktree items of the graph's
 * branch and commit menus (#513), the menu of the conflict banner's
 * files (#411), and the worktree cleanup dialog (#759).
 *
 * Importing it only marks the page; `startDesktopEntry` starts what the page
 * shows. The app calls it, handing in what the webview may not import itself:
 * the editors, which are Monaco's (`apps/desktop/src/web/page.ts`). */

import {
  askInGraphDialog,
  type GraphMenuContributions,
  startGitGraphView,
  tellInGraphDialog
} from "@ging/webview/gitGraphView";
import { formatDate } from "@ging/webview/utils/date";
import { escapeHtml } from "@ging/webview/utils/html";
import { sendMessage } from "@ging/webview/utils/vscode";

import { createGraphConflictMenu } from "./conflictOpen/conflictMenu";
import { isFileBlameHostMessage } from "./diff/blameProtocol";
import { createDiffPanel } from "./diff/diffPanel";
import {
  type DiffHunkRequest,
  isMergeSaveDeclinedMessage,
  isSaveMergeAnswer,
  isShowDiffMessage,
  isShowFileMessage,
  isShowMergeMessage
} from "./diff/protocol";
import type { EditorFactory } from "./editors";
import { startFileHistoryPanel } from "./fileHistory/fileHistoryPanel";
import { reportFirstCommitRow } from "./firstCommitRow";
import { createGraphWorktreeMenu } from "./graphWorktreeMenu";
import { type HostPromptReply, isHostPromptMessage } from "./hostPrompt";
import { createHostPromptOverlay } from "./hostPromptOverlay";
import { postToHost } from "./postToHost";
import { addScrollbarStyles } from "./scrollbarStyles";
import type { SettingsPageState } from "./settings/protocol";
import { startSettingsPage } from "./settings/settingsPage";
import {
  isSideViewLayout,
  isSideViewStateMessage,
  isSideViewUi,
  type SideViewLayout,
  type SideViewOrder,
  sideViewOrderOf,
  type SideViewSectionsOpen,
  type SideViewUi,
  sideViewSectionsOpenOf
} from "./sideViews/protocol";
import { startSideViews } from "./sideViews/sideViews";
import { startWelcomePage } from "./welcome/welcomePage";
import { startWindowPage } from "./window/windowPage";
import type { WorkingTreeShowDiffRequest } from "./workingTree/protocol";
import { startWorkingTreePanel } from "./workingTree/workingTreePanel";
import { startWorktreeCleanupDialog } from "./worktreeCleanup/worktreeCleanupDialog";

/** Which entry the page loaded, for the desktop host's E2E to read (#386).
 *  The extension's bundle must never contain it
 *  (`apps/vscode/tests/backend/webviewEntries.test.ts`). */
const DESKTOP_ENTRY_MARKER = "ging-desktop-entry";

/** A reply to the host's prompts, posted where the graph posts its requests. */
const replyToHost: (reply: HostPromptReply) => void = postToHost;

/** Show the host's prompts as they arrive, and tell it the page is listening:
 *  it holds them back until then. Its messages reach the graph's listener too,
 *  which drops them; this one drops everything that is not a prompt. */
function listenForHostPrompts() {
  const overlay = createHostPromptOverlay((id, answer) =>
    replyToHost({ command: "hostPromptAnswer", id, answer })
  );
  window.addEventListener("message", (event: MessageEvent) => {
    if (isHostPromptMessage(event.data)) overlay.enqueue(event.data);
  });
  replyToHost({ command: "hostPromptReady" });
}

/** Not `RequestMessage`s either: a working tree file's diff asked for (#460)
 *  and a hunk staged from it (#406). */
const askHost: (request: WorkingTreeShowDiffRequest | DiffHunkRequest) => void = postToHost;

/** Show the diffs the host sends (#404) in the diff viewer, the conflicts it
 *  sends to be merged (#707) in its merge editor, and the files it sends to
 *  be read (#405), with their blame (#409). Like the prompts' listener, this
 *  one drops everything else; the graph's drops these. One that cannot be
 *  shown is said in the viewer, and, uncaught, reaches the graph's error
 *  reporter (ADR-0016). A hunk staged or unstaged in a diff (#406) is the
 *  host's to apply. */
function listenForDiffs(editors: EditorFactory) {
  // A hunk staged or unstaged (#406), and a file's blame (#409), are asked
  // of the host past the graph's requests.
  // The merge editor's save is the graph's own action (#703), its answer
  // heard here as well as by the graph, which refreshes on it; its questions
  // are asked, and its refusals said, in the graph's dialog (#707).
  const panel = createDiffPanel(editors, {
    askHunk: askHost,
    askBlame: postToHost,
    merge: {
      save: sendMessage,
      confirm: (question, action, yes) => askInGraphDialog(escapeHtml(question), action, yes),
      tell: tellInGraphDialog
    }
  });
  window.addEventListener("message", (event: MessageEvent) => {
    if (isShowDiffMessage(event.data)) void panel.show(event.data);
    else if (isShowFileMessage(event.data)) void panel.showFile(event.data);
    else if (isFileBlameHostMessage(event.data)) panel.blame(event.data);
    else if (isShowMergeMessage(event.data)) void panel.showMerge(event.data);
    else if (isSaveMergeAnswer(event.data)) panel.mergeSaved(event.data);
    else if (isMergeSaveDeclinedMessage(event.data)) panel.mergeDeclined(event.data);
  });
}

document.documentElement.dataset.gingEntry = DESKTOP_ENTRY_MARKER;

/** A page its host served without what it boots from is the host's mistake.
 *  Said where it hears the webview's failures (ADR-0016), not left blank. */
function reportMissing(what: string): void {
  sendMessage({
    command: "reportError",
    report: {
      origin: "uncaught",
      command: null,
      message: `The desktop host served a ${what}`,
      stack: null
    }
  });
}

/** The side views' column as the host served the page with it (#459): the
 *  `sideViewLayout` global, so the column opens as wide as it was left, or
 *  hidden, rather than first at its default; the default without one. */
function servedSideViewLayout(): SideViewLayout | undefined {
  const served = (globalThis as { sideViewLayout?: unknown }).sideViewLayout;
  return isSideViewLayout(served) ? served : undefined;
}

/** Which side views the host served the page with open or closed: the
 *  `sideViewSections` global, so they open as the user last left them; each
 *  view's default without one. */
function servedSideViewSections(): SideViewSectionsOpen {
  return sideViewSectionsOpenOf((globalThis as { sideViewSections?: unknown }).sideViewSections);
}

/** The side views top to bottom as the host served the page with them: the
 *  `sideViewOrder` global, so they sit as the user last dragged them; the
 *  default order without one. */
function servedSideViewOrder(): SideViewOrder {
  return sideViewOrderOf((globalThis as { sideViewOrder?: unknown }).sideViewOrder);
}

/** What of the side views the user expanded and how far each was scrolled on
 *  the Tab's last page, as the host served the page with it: the `sideViewUi`
 *  global, so a Tab switched to another worktree keeps its trees as they were
 *  (ADR-0034); null on a Tab's first page, which opens at the defaults. */
function servedSideViewUi(): SideViewUi | null {
  const served = (globalThis as { sideViewUi?: unknown }).sideViewUi;
  return isSideViewUi(served) ? served : null;
}

/** The graph's worktree items (#513), added to its branch and commit menus as
 *  it starts (ADR-0035), and the conflict banner's files' menu (#411), their
 *  words from the side views' state as it comes: this listener drops
 *  everything else, as the side views' own drops this one's concern. */
function graphMenus(): GraphMenuContributions {
  const worktree = createGraphWorktreeMenu(postToHost);
  const conflict = createGraphConflictMenu(postToHost);
  window.addEventListener("message", (event: MessageEvent) => {
    if (!isSideViewStateMessage(event.data)) return;
    worktree.hear(event.data);
    conflict.hear(event.data);
  });
  return { ...worktree.contributions, ...conflict.contributions };
}

/** What the app hands the desktop entry: what the webview may not import. */
export type DesktopEntryDeps = {
  /** The editors the diff viewer draws with (editors.ts). */
  editors: EditorFactory;
};

/**
 * Start what the page shows. The desktop host states which kind of page it
 * served (#388): a graph, the settings (#397), the window's own page (#393),
 * a new tab's Welcome page (#501), or a notice in place of a graph, which only
 * listens for the command palette (ADR-0051). Once per page.
 */
export function startDesktopEntry({ editors }: DesktopEntryDeps): void {
  // Every page's scrollbars, as VS Code would have drawn them (#500).
  addScrollbarStyles(document);
  switch (document.documentElement.dataset.gingPage) {
    case "graph":
      if (typeof viewState === "undefined") {
        reportMissing("graph page without a viewState");
      } else {
        // Its branch and commit menus carry the worktree items (#513), and
        // its conflict banner's files a menu of the ways to open them (#411).
        const graph = startGitGraphView(graphMenus());
        // When it draws its first commit row, for the host's log (#490).
        reportFirstCommitRow(document, postToHost);
        // The side views sit beside the graph, in this page (#399).
        const column = startSideViews(
          graph,
          servedSideViewLayout(),
          servedSideViewSections(),
          servedSideViewUi(),
          servedSideViewOrder()
        );
        // The worktree cleanup dialog the Worktrees view opens (#759).
        startWorktreeCleanupDialog(graph, postToHost);
        // The graph's host instance asks here (#390), and the command palette
        // opens here, as on every Tab's page (ADR-0051).
        listenForHostPrompts();
        // The column's Changes view, on the graph's repository (#403), asking
        // in the graph's own dialog before it rewrites pushed history (#407).
        // Its files' diffs open in the diff viewer, by the host (#460).
        // A conflicted file's menu, of the ways to open it (#411), is the
        // graph's own context menu.
        startWorkingTreePanel(column.changesView, {
          confirm: askInGraphDialog,
          contextMenu: graph.showContextMenu,
          showDiff: (file, area) =>
            askHost({
              command: "workingTreeShowDiff",
              path: file.path,
              ...(file.oldPath !== undefined && { oldPath: file.oldPath }),
              area
            })
        });
        // And what it opens a diff (#404) or a file (#405) in: over the
        // graph it is of.
        listenForDiffs(editors);
        // A file's history (#408), from the Commit Details View's files and
        // from the application menu, its dates written as the graph's are.
        startFileHistoryPanel(graph, {
          formatDate: (seconds) => formatDate(new Date(seconds * 1000), viewState.dateCustomFormat)
        });
      }
      break;
    case "settings": {
      const state = (globalThis as { settingsPage?: SettingsPageState }).settingsPage;
      const root = document.getElementById("settings");
      if (state === undefined || root === null) reportMissing("settings page without its settings");
      else {
        startSettingsPage(state, root);
        listenForHostPrompts();
      }
      break;
    }
    case "notice":
      listenForHostPrompts();
      break;
    case "window": {
      const strip = document.getElementById("tabStrip");
      if (strip === null) reportMissing("window page without its tab strip");
      else startWindowPage(strip);
      break;
    }
    case "welcome": {
      const welcome = document.getElementById("welcome");
      if (welcome === null) {
        reportMissing("new tab's page without its Welcome page");
      } else {
        startWelcomePage(welcome);
        // A new tab's questions (#501): Clone Repository's, the credentials
        // its git asks for, and the menu's that ask with no repository.
        listenForHostPrompts();
      }
      break;
    }
  }
}
