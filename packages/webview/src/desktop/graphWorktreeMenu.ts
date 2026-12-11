/* The desktop entry's worktree items in the graph's own branch and commit
 * menus (#513), handed to `startGitGraphView` (ADR-0035): Checkout in New
 * Worktree… on a branch — the Branches view's item (#509), greyed out on the
 * same branches for the same reasons — and a worktree from a commit, on a new
 * branch made there. Both are the desktop host's own, outside the action
 * catalogue, so no `contextMenuActionsVisibility` key hides them.
 *
 * Their words and whether the Tab has worktrees to add to come with the side
 * views' state: none before it lands, as with the file history's item
 * (ADR-0031's addendum of #408); none in a standalone worktree Tab, which has
 * no Worktrees view (#516). What they ask goes to the host as the side views'
 * requests, where the worktree is added as the Branches view's is. */

import type { GraphMenuContributions } from "@ging/webview/gitGraphView";
import { escapeHtml } from "@ging/webview/utils/html";

import { checkoutInNewWorktreeItem } from "./sideViews/branchMenu";
import type { SideViewRequest, SideViewStateMessage } from "./sideViews/protocol";

/** What the items are drawn from: the side views' state, as last heard. */
type Heard = Pick<SideViewStateMessage, "worktreesShown" | "strings">;

export type GraphWorktreeMenu = {
  /** The items, for `startGitGraphView`. */
  contributions: GraphMenuContributions;
  /** The side views' state the host sent last. */
  hear(state: Heard): void;
};

/** The graph's worktree items, posting what they ask through `post`. */
export function createGraphWorktreeMenu(
  post: (request: SideViewRequest) => void
): GraphWorktreeMenu {
  let heard: Heard | null = null;
  /** The side views' words, where the Tab can add a worktree now. */
  const words = () => (heard !== null && heard.worktreesShown ? heard.strings : null);
  return {
    hear: (state) => {
      heard = state;
    },
    contributions: {
      branch: (target) => {
        const strings = words();
        if (strings === null) return [];
        return [
          checkoutInNewWorktreeItem(
            target.ref,
            target,
            {
              label: strings.checkoutInNewWorktree,
              head: strings.checkoutInNewWorktreeHead,
              elsewhere: strings.checkoutInNewWorktreeElsewhere
            },
            () => post({ command: "sideViewAddWorktree", branch: target.ref })
          )
        ];
      },
      commit: (hash) => {
        const strings = words();
        if (strings === null) return [];
        return [
          {
            title: escapeHtml(strings.createWorktreeFromCommit),
            icon: "worktree",
            onClick: () => post({ command: "sideViewAddWorktreeAtCommit", commit: hash })
          }
        ];
      }
    }
  };
}
