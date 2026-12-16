/* A conflicted file opened the way the user picks (#411), on the desktop
 * page: the built-in merge editor or the merge tool configured for git. Its
 * name in the graph's conflict banner and the working tree panel's button
 * open it by default — the merge tool when one is configured, the merge
 * editor otherwise, decided by the host — and their context menus offer both
 * ways by name, so the other one is always there.
 *
 * The banner is the graph's, shared with VS Code: its menu is added by the
 * desktop entry as the graph starts (`GraphMenuContributions.conflictFile`,
 * ADR-0035); the VS Code entry adds none, and its banner has no menu. The
 * banner's words come with the side views' state, as the graph's worktree
 * items' do (graphWorktreeMenu.ts): no menu before it lands. */

import type {
  ConflictOpener,
  GraphOpenConflictRequest
} from "@ging/webview/desktop/conflictOpen/protocol";
import type { SideViewStateMessage } from "@ging/webview/desktop/sideViews/protocol";
import type { GraphMenuContributions } from "@ging/webview/gitGraphView";
import { escapeHtml } from "@ging/webview/utils/html";

/** The items' words, in the host's language. */
export type ConflictOpenStrings = { openInMergeEditor: string; openInMergeTool: string };

/** The menu of a conflicted file: each way by name, `open` with the one
 *  chosen. */
export function conflictOpenItems(
  strings: ConflictOpenStrings,
  open: (using: ConflictOpener) => void
): ContextMenuElement[] {
  return [
    {
      title: escapeHtml(strings.openInMergeEditor),
      icon: "gitMerge",
      onClick: () => open("mergeEditor")
    },
    { title: escapeHtml(strings.openInMergeTool), onClick: () => open("mergeTool") }
  ];
}

export type GraphConflictMenu = {
  /** The banner's menu, for `startGitGraphView`. */
  contributions: Pick<GraphMenuContributions, "conflictFile">;
  /** The side views' state the host sent last. */
  hear(state: Pick<SideViewStateMessage, "strings">): void;
};

/** The graph's conflict banner's menu, posting what it asks through `post`. */
export function createGraphConflictMenu(
  post: (request: GraphOpenConflictRequest) => void
): GraphConflictMenu {
  let strings: ConflictOpenStrings | null = null;
  return {
    hear: (state) => {
      strings = state.strings;
    },
    contributions: {
      conflictFile: (filePath) =>
        strings === null
          ? []
          : conflictOpenItems(strings, (using) =>
              post({ command: "graphOpenConflict", filePath, using })
            )
    }
  };
}
