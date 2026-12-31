/* The side views' styles (#399). Written into the page by the desktop entry's
 * own bundle rather than added to media/main.css, which ships in the
 * extension too (ADR-0031); only the `--vscode-*` variables the desktop
 * theme provides (apps/desktop/tests/theme.test.ts).
 *
 * The column is the region ADR-0031 drew for it: the left edge of the window,
 * full height, `position: fixed`, owning `body`'s `padding-left` so the graph —
 * which measures the window's scroll — keeps the document's scroll and loses
 * only the column's width. The two things of the graph's that span the window
 * (the docked Commit Details View and `#scrollShadow`) give up the same width
 * on their left. The scroll shadow is pinned by its two edges, the window's
 * right one its right.
 *
 * The column's first view is Changes, the working tree panel's (#403), as
 * VS Code's Changes view heads its Source Control side bar. */

import { MODAL_BACKDROP } from "@ging/webview/desktop/modalBackdrop";

import { SIDE_VIEW_WIDTH } from "./protocol";

/** A row of a tree, in CSS pixels: what the Branches tree's window of drawn
 *  rows is reckoned in (#459). */
export const SIDE_VIEW_ROW_HEIGHT = 22;

export const SIDE_VIEW_STYLES = `
:root { --ging-side-view-width: ${SIDE_VIEW_WIDTH}px; }
/* A dialog of the graph's keeps this column out of reach too, so what it lies
   over is shaded, as under the page's other dialogs: its backing spans the
   window, above the column. */
#dialogBacking.active { background-color: ${MODAL_BACKDROP}; }
body.gingSideViews { padding-left: var(--ging-side-view-width); }
body.gingSideViews #commitDetails.docked { left: var(--ging-side-view-width); }
body.gingSideViews #scrollShadow.active { left: var(--ging-side-view-width); right: 0; width: auto; }
#sideViews {
  position: fixed; top: 0; bottom: 0; left: 0; width: var(--ging-side-view-width); box-sizing: border-box;
  display: flex; flex-direction: column; overflow: hidden; z-index: 10;
  border-right: 1px solid var(--vscode-panel-border);
  background-color: var(--vscode-editor-background); color: var(--vscode-foreground);
  font-family: var(--vscode-font-family); font-size: 13px; user-select: none;
}
#sideViews[hidden], #sideViewResizer[hidden] { display: none; }
/* The column's edge (#459): a sash over its border, as VS Code's between two
   views, drawn in the focus colour while it is pointed at, dragged or has the
   keyboard. */
#sideViewResizer {
  position: fixed; top: 0; bottom: 0; left: calc(var(--ging-side-view-width) - 3px); width: 5px;
  z-index: 11; cursor: col-resize; touch-action: none; outline: none;
}
#sideViewResizer:hover, #sideViewResizer:focus-visible, body.sideViewResizing #sideViewResizer {
  background-color: var(--vscode-focusBorder);
}
body.sideViewResizing { cursor: col-resize; user-select: none; }
.sideView { display: flex; flex-direction: column; min-height: 0; flex: 0 0 auto; border-bottom: 1px solid var(--vscode-panel-border); }
/* As tall as what it lists, up to half the column: the views under it keep
   the rest. */
#changesView.open { flex: 0 1 auto; max-height: 50%; }
#branchesView.open { flex: 2 1 0; }
#remotesView.open { flex: 1 1 0; }
#stashView.open { flex: 1 1 0; }
/* As tall as its few rows, up to a share of the column (#506). */
#worktreesView.open { flex: 0 1 auto; max-height: 30%; }
/* A view dragged by its heading to another place in the column: the line
   says where it lands. */
.sideView.sideViewDragged { opacity: 0.5; }
.sideView.sideViewDropBefore { box-shadow: inset 0 2px 0 var(--vscode-focusBorder); }
.sideView.sideViewDropAfter { box-shadow: inset 0 -2px 0 var(--vscode-focusBorder); }
body.sideViewReordering, body.sideViewReordering * { cursor: grabbing !important; }
/* None in a standalone worktree Tab (#516). */
.sideView[hidden] { display: none; }
/* One line however narrow the column: the buttons with no room beside the
   title go into its "…" menu (headerFit.ts), and past that the title is cut
   short, never wrapped. */
.sideViewHeader { display: flex; align-items: center; height: 24px; padding: 0 4px 0 2px; flex: 0 0 auto; white-space: nowrap; overflow: hidden; }
.sideViewTitle {
  display: flex; align-items: center; gap: 2px; flex: 1 1 auto; min-width: 0; height: 100%; padding: 0;
  border: 0; background: transparent; color: inherit; font: inherit; font-size: 11px; font-weight: bold;
  text-transform: uppercase; text-align: left; cursor: pointer; white-space: nowrap;
}
.sideViewTitle > svg { flex: 0 0 auto; }
.sideViewTitleText { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sideViewTitle svg, .sideViewTwisty svg { fill: currentColor; transition: transform 0.1s; }
.sideView:not(.open) .sideViewTitle svg { transform: rotate(-90deg); }
.sideViewTitle:focus-visible, .sideViewActions button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.sideViewActions { display: flex; gap: 2px; flex: 0 0 auto; }
.sideViewActions button {
  display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0;
  border: 0; border-radius: 4px; background: transparent; color: var(--vscode-icon-foreground); cursor: pointer;
}
.sideViewActions button:hover { background-color: var(--vscode-toolbar-hoverBackground); }
/* Clean Up Worktrees… while there is none but the main one (#759). */
.sideViewActions button:disabled { color: var(--vscode-disabledForeground); cursor: default; }
.sideViewActions button:disabled:hover { background-color: transparent; }
.sideViewActions svg { fill: currentColor; }
.sideViewActions button[hidden] { display: none; }
.sideView:not(.open) .sideViewActions, .sideView:not(.open) .sideViewBody { display: none; }
.sideViewBody { flex: 1 1 auto; min-height: 0; overflow: auto; }
/* The tree itself has the keyboard when its row is out of the Branches
   tree's window, or a click landed between rows (#535): outlined as a row
   with the keyboard is, where the keyboard brought it there (#627). */
.sideViewBody:focus-visible { outline: 1px solid var(--vscode-list-focusOutline); outline-offset: -1px; }
/* The Branches tree's drawn rows (#459): as tall as all of its rows, the
   ones drawn pushed down to where they sit. */
.sideViewRows { box-sizing: border-box; }
.sideViewRow { display: flex; align-items: center; height: ${SIDE_VIEW_ROW_HEIGHT}px; padding-right: 8px; white-space: nowrap; cursor: pointer; }
.sideViewRow:hover { background-color: var(--vscode-list-hoverBackground); }
.sideViewRow.selected { background-color: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
/* As VS Code's lists: the selection of a list without the keyboard is drawn
   quieter, the theme's inactive selection with the text left as it is. */
#sideViews:not(:focus-within) .sideViewRow.selected { background-color: var(--vscode-list-inactiveSelectionBackground); color: inherit; }
.sideViewRow:focus { outline: 1px solid var(--vscode-list-focusOutline); outline-offset: -1px; }
.sideViewRow.contextMenuActive { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.sideViewTwisty { display: flex; align-items: center; justify-content: center; width: 16px; flex: 0 0 16px; }
.sideViewRow[aria-expanded="false"] .sideViewTwisty svg { transform: rotate(-90deg); }
.sideViewIcon { display: flex; align-items: center; width: 16px; flex: 0 0 16px; margin-right: 4px; }
.sideViewIcon svg { fill: currentColor; }
.sideViewLabel { overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; min-width: 0; }
.sideViewRow.group .sideViewLabel { font-size: 11px; font-weight: bold; text-transform: uppercase; }
.sideViewRow.dimmed .sideViewLabel { color: var(--vscode-disabledForeground); }
/* The Tab's current worktree (#506). */
.sideViewRow.worktree.current .sideViewLabel { font-weight: bold; }
/* One another Tab shows (#516): its description says so. */
.sideViewRow.worktree.elsewhere .sideViewLabel { font-style: italic; }
.sideViewDescription { margin-left: 6px; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; min-width: 0; color: var(--vscode-descriptionForeground); font-size: 12px; }
.sideViewRow.selected .sideViewDescription { color: inherit; }
/* A worktree's locked and prunable badges (#627): after its description, not
   in it, so a long path is what the ellipsis cuts and the badges stay whole;
   the path gives way, not the folder's name, which keeps up to half the row.
   (A shrink of its own, however small, cuts a fraction of a pixel off the
   name: enough for an ellipsis.) */
.sideViewRow.worktree .sideViewLabel { flex-shrink: 0; max-width: 50%; }
.sideViewWorktreeBadge { margin-left: 6px; flex: 0 0 auto; color: var(--vscode-descriptionForeground); font-size: 12px; }
.sideViewRow.selected .sideViewWorktreeBadge { color: inherit; }
/* A stash file's change, as VS Code's file decorations colour it; a rename as
   the working tree panel colours one (#403), the theme having no colour of its
   own for it. */
.sideViewFileBadge { margin-left: auto; padding-left: 6px; flex: 0 0 auto; font-size: 12px; }
.sideViewFileBadge.badgeA { color: var(--vscode-gitDecoration-addedResourceForeground); }
.sideViewFileBadge.badgeM, .sideViewFileBadge.badgeR { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
.sideViewFileBadge.badgeD { color: var(--vscode-gitDecoration-deletedResourceForeground); }
.sideViewFileBadge.badgeU { color: var(--vscode-gitDecoration-untrackedResourceForeground); }
.sideViewRow.selected .sideViewFileBadge { color: inherit; }
.sideViewBadge { margin-left: auto; padding-left: 6px; flex: 0 0 auto; color: var(--vscode-descriptionForeground); }
.sideViewEmpty { padding: 6px 12px; color: var(--vscode-descriptionForeground); white-space: normal; }
.sideViewEmpty button {
  display: block; margin-top: 6px; padding: 2px 8px; border: 1px solid var(--vscode-button-border, transparent);
  border-radius: 2px; background-color: var(--vscode-button-background); color: var(--vscode-button-foreground);
  font: inherit; cursor: pointer;
}
.sideViewEmpty button:hover { background-color: var(--vscode-button-hoverBackground); }
`;
