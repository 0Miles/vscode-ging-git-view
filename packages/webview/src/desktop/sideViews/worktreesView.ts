/* The desktop host's Worktrees side view (#506), under the Stash view: every
 * worktree of the Tab's repository, the main one first — drawn with the repo
 * icon, a linked one with VS Code's worktree icon, as VS Code's Source Control
 * Repositories list draws them — its branch, or its commit when detached, and
 * whether it is locked or prunable. The Tab's current worktree is marked, and
 * so is one another Tab shows (#516). A standalone worktree Tab has none of
 * it: the view is hidden.
 *
 * Choosing a row asks the host to switch the Tab to it: the host checks it is
 * a working tree to show, says why when it is not, and opens the Tab's graph
 * on it. A bare or prunable row is offered no switch. Every request names a
 * row by the path the host listed, and the host acts only on one it listed
 * last.
 *
 * A linked worktree's menu locks or unlocks it (#511); the main one's greys
 * both out. The title bar's Prune Worktrees… is greyed out while no row is
 * prunable, and its Clean Up Worktrees… (#759) while there is none but the
 * main one. */

import { ELLIPSIS } from "@ging/webview/utils/git";
import { escapeHtml } from "@ging/webview/utils/html";
import { svgIcons } from "@ging/webview/utils/icons";

import type {
  SideViewRequest,
  SideViewStateMessage,
  SideViewWorktree,
  SideViewWorktreeAction
} from "./protocol";
import {
  isMenuKey,
  keyboardMenuEvent,
  moveTabStop,
  redrawTree,
  rowOf,
  treeKeys,
  treePosition
} from "./tree";

const worktreeKey = (path: string) => "worktree:" + path;

/** A worktree's menu: Open in New Tab (#516) — greyed out on the Tab's own
 *  worktree, saying it is in this Tab already, and where there is no working
 *  tree to show — Reveal in File Explorer — greyed out where git says its
 *  folder is not there — Copy Path, then Lock… and Unlock (#511): the one
 *  that does not apply greyed out, and both on the main worktree, saying
 *  why — and Remove… (#510), greyed out saying why where the host refuses
 *  it. */
export function worktreeMenu(
  worktree: SideViewWorktree,
  strings: SideViewStateMessage["strings"],
  run: (action: SideViewWorktreeAction) => void
): ContextMenuElement[] {
  return [
    {
      title: escapeHtml(strings.openWorktreeInNewTab),
      icon: "worktree",
      disabled: worktree.current || !worktree.switchable,
      ...(worktree.current ? { tooltip: strings.alreadyInThisTab } : {}),
      onClick: () => run("openInNewTab")
    },
    {
      title: escapeHtml(strings.revealWorktree),
      icon: "openFolder",
      disabled: worktree.prunable,
      onClick: () => run("reveal")
    },
    { title: escapeHtml(strings.copyWorktreePath), icon: "copy", onClick: () => run("copyPath") },
    null,
    {
      title: escapeHtml(strings.lockWorktree),
      disabled: worktree.main || worktree.locked,
      ...(worktree.main ? { tooltip: strings.mainWorktreeNotLocked } : {}),
      onClick: () => run("lock")
    },
    {
      title: escapeHtml(strings.unlockWorktree),
      disabled: worktree.main || !worktree.locked,
      ...(worktree.main ? { tooltip: strings.mainWorktreeNotLocked } : {}),
      onClick: () => run("unlock")
    },
    {
      title: escapeHtml(strings.removeWorktree) + ELLIPSIS,
      icon: "trash",
      disabled: worktree.removeRefused !== null,
      ...(worktree.removeRefused === null ? {} : { tooltip: worktree.removeRefused }),
      onClick: () => run("remove")
    }
  ];
}

export type WorktreesView = {
  /** The host's state of every view: this one's part of it. */
  update(state: SideViewStateMessage): void;
};

/** Draw the Worktrees view in `view`, its section of the side views'
 *  column. */
export function createWorktreesView(
  view: HTMLElement,
  deps: {
    post(message: SideViewRequest): void;
    showContextMenu: (e: Event, items: ContextMenuElement[], source: HTMLElement) => void;
  },
  /** Whether the view opens as the user last left it, in this Tab or another
   *  before it: then the listing leaves it so. */
  remembered = false
): WorktreesView {
  const body = view.querySelector<HTMLElement>(".sideViewBody")!;
  const title = view.querySelector<HTMLElement>(".sideViewTitle")!;
  let state: SideViewStateMessage | null = null;
  /** The row holding the tree's tab stop, by key. */
  let focusKey: string | null = null;
  /** Whether the user opened or closed the view, on this page or as the app
   *  remembers it: from then on it stays as they left it, whatever the
   *  listing. */
  let userToggled = remembered;

  const worktrees = (): SideViewWorktree[] => state?.worktrees ?? [];
  const worktreeOf = (path: string | undefined) =>
    path === undefined ? undefined : worktrees().find((w) => w.path === path);

  title.addEventListener("click", () => {
    userToggled = true;
  });

  /** Open while the repository has a linked worktree — to go between it and
   *  the main one — closed while it has the main one alone; until the user
   *  says otherwise on this page. */
  const applyDefaultOpen = () => {
    if (userToggled || state?.worktrees === null || state === null) return;
    const open = worktrees().length > 1;
    view.classList.toggle("open", open);
    title.setAttribute("aria-expanded", String(open));
  };

  /** A worktree's row, the `index`th of `listed`. */
  const rowHtml = (
    w: SideViewWorktree,
    index: number,
    listed: readonly SideViewWorktree[]
  ): string => {
    const key = worktreeKey(w.path);
    const classes = ["sideViewRow", "worktree"];
    if (w.current) classes.push("current");
    if (!w.switchable) classes.push("dimmed");
    if (w.elsewhere) classes.push("elsewhere");
    const badges = [
      ...(w.locked ? [w.lockedLabel] : []),
      ...(w.prunable ? [strings().prunable] : [])
    ];
    return `<div class="${classes.join(" ")}" role="treeitem" aria-level="1" ${treePosition(index, listed.length)}${
      w.current ? ' aria-current="true"' : ""
    }${w.switchable ? "" : ' aria-disabled="true"'} tabindex="${key === focusKey ? 0 : -1}" data-key="${escapeHtml(key)}" data-path="${escapeHtml(w.path)}" title="${escapeHtml(w.tooltip)}" style="padding-left:8px"><span class="sideViewIcon">${
      w.main ? svgIcons.repo : svgIcons.worktree
    }</span><span class="sideViewLabel">${escapeHtml(w.label)}</span><span class="sideViewDescription">${escapeHtml(w.description)}</span>${badges
      .map((badge) => `<span class="sideViewWorktreeBadge">${escapeHtml(badge)}</span>`)
      .join("")}</div>`;
  };

  const strings = () => state!.strings;

  /** Prune Worktrees… is offered while a row is prunable, `git worktree
   *  prune` having nothing to do otherwise; Clean Up Worktrees… while there is
   *  a linked worktree. The title bar's buttons are drawn before the rows
   *  are. */
  const applyTitleActions = () => {
    const offer = (action: string, offered: boolean) => {
      const button = view.querySelector<HTMLButtonElement>(
        `.sideViewActions button[data-action="${action}"]`
      );
      if (button !== null) button.disabled = !offered;
    };
    offer(
      "pruneWorktrees",
      worktrees().some((w) => w.prunable)
    );
    offer(
      "cleanUpWorktrees",
      worktrees().some((w) => !w.main)
    );
  };

  const render = () => {
    const listed = worktrees();
    if (state === null || state.worktrees === null || listed.length === 0) {
      body.innerHTML = "";
      return;
    }
    const keys = listed.map((w) => worktreeKey(w.path));
    if (focusKey === null || !keys.includes(focusKey)) {
      focusKey = worktreeKey((listed.find((w) => w.current) ?? listed[0]).path);
    }
    redrawTree(body, listed.map(rowHtml).join(""), focusKey);
  };

  /** Ask the host to switch the Tab to `row`'s worktree: not the Tab's own,
   *  nor one offered no switch. */
  const activate = (row: HTMLElement) => {
    focusKey = row.dataset.key!;
    const w = worktreeOf(row.dataset.path);
    if (w === undefined || w.current || !w.switchable) return;
    deps.post({ command: "sideViewWorktree", action: "switch", path: w.path });
  };

  const openMenu = (e: Event, row: HTMLElement) => {
    const w = worktreeOf(row.dataset.path);
    if (w === undefined || state === null) return;
    deps.showContextMenu(
      e,
      worktreeMenu(w, state.strings, (action) =>
        deps.post({ command: "sideViewWorktree", action, path: w.path })
      ),
      row
    );
  };

  body.addEventListener("click", (e) => {
    const row = rowOf(e.target);
    if (row === null) return;
    // The keys go on from the row clicked, before any state comes (#678).
    moveTabStop(body, row);
    activate(row);
  });
  body.addEventListener("contextmenu", (e) => {
    const row = rowOf(e.target);
    if (row === null) return;
    e.preventDefault();
    // Not on to the document, whose listener closes the menu just raised.
    e.stopPropagation();
    focusKey = row.dataset.key!;
    moveTabStop(body, row);
    openMenu(e, row);
  });

  treeKeys(
    body,
    (row, e) => {
      if (e.key === "Enter" || e.key === " ") {
        activate(row);
        return true;
      }
      if (isMenuKey(e)) {
        openMenu(keyboardMenuEvent(), row);
        return true;
      }
      return false;
    },
    (next) => {
      focusKey = next.dataset.key!;
    }
  );

  return {
    update(next) {
      state = next;
      // None in a standalone worktree Tab (#516).
      view.hidden = !next.worktreesShown;
      applyDefaultOpen();
      applyTitleActions();
      render();
    }
  };
}
