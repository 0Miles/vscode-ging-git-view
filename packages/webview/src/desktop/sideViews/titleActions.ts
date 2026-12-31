/* The desktop side views' headings — each view's buttons and its "…" menu —
 * drawn from the shared declaration (`SIDE_VIEW_TITLE_ACTIONS`, ADR-0010's
 * addendum on title actions), which VS Code's package.json `view/title` rows
 * are held to. This module only draws; what a click does is sideViews.ts's,
 * one handler per action. */

import {
  type PlainTitleAction,
  SIDE_VIEW_TITLE_ACTIONS,
  type SideViewName,
  type TitleButton,
  type TitleIcon,
  type TitleMenuItem,
  type TitleWords
} from "@ging/shared/backend/utils/sideViewTitleActions";
import { escapeHtml } from "@ging/webview/utils/html";
import { type SvgIconName, svgIcons } from "@ging/webview/utils/icons";

import type { SideViewStrings, SideViewToggleField } from "./protocol";

/** Each codicon the declaration names, as this page draws it. A declared icon
 *  with no entry here fails to compile, and so does an entry naming no SVG. */
const TITLE_ICONS = {
  add: "add",
  checklist: "checklist",
  cloud: "cloud",
  "cloud-slash": "cloudSlash",
  "collapse-all": "collapseAll",
  "git-merge": "gitMerge",
  "git-pull-request": "gitPullRequest",
  history: "history",
  refresh: "refresh",
  search: "search",
  trash: "trash"
} as const satisfies Record<TitleIcon, SvgIconName>;

/** The Branches view's toggles as the host last said; none yet, all off. */
export type TitleToggles = Record<SideViewToggleField, boolean> | undefined;

/** The page's words for a declared title: a declared key the host does not
 *  word fails to compile. */
const words = (strings: SideViewStrings, key: TitleWords): string => strings[key];

/** What a button shows now: a toggle, the face of its state. */
function face(button: TitleButton, toggles: TitleToggles) {
  if (!("field" in button)) return button;
  return (toggles?.[button.field] ?? false) ? button.on : button.off;
}

/** The buttons of `view`'s heading, in the declared order, then — where the
 *  view has a "…" menu, as VS Code draws one only then — More Actions. */
export function titleButtonsHtml(
  view: SideViewName,
  strings: SideViewStrings,
  toggles: TitleToggles
): string {
  const declared = SIDE_VIEW_TITLE_ACTIONS[view];
  const buttons: [string, string, string][] = declared.buttons.map((button) => {
    const shown = face(button, toggles);
    return [button.action, svgIcons[TITLE_ICONS[shown.icon]], words(strings, shown.title)];
  });
  if (declared.overflow.length > 0) buttons.push(["more", svgIcons.ellipsis, strings.more]);
  return buttons
    .map(
      ([action, icon, label]) =>
        `<button type="button" data-action="${action}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${icon}</button>`
    )
    .join("");
}

/** The declared button of `view` a heading's `data-action` names, if any. */
export const titleButton = (view: SideViewName, action: string): TitleButton | undefined =>
  SIDE_VIEW_TITLE_ACTIONS[view].buttons.find((button: TitleButton) => button.action === action);

/** What the menu's items do: a plain action runs its handler, a toggle flips
 *  its field. `disabled` says which plain ones are greyed out now. */
export type TitleRunners = {
  run: (action: PlainTitleAction) => void;
  disabled: (action: PlainTitleAction) => boolean;
  flip: (field: SideViewToggleField) => void;
};

/** `view`'s "…" menu: its groups in order, a divider between two. A toggle is
 *  one item, checked while its field is on. */
export function titleMenu(
  view: SideViewName,
  strings: SideViewStrings,
  toggles: TitleToggles,
  runners: TitleRunners
): ContextMenuElement[] {
  const item = (entry: TitleMenuItem): ContextMenuElement =>
    "field" in entry
      ? {
          title: escapeHtml(words(strings, entry.title)),
          checked: toggles?.[entry.field] ?? false,
          onClick: () => runners.flip(entry.field)
        }
      : {
          title: escapeHtml(words(strings, entry.title)),
          icon: TITLE_ICONS[entry.icon],
          disabled: runners.disabled(entry.action),
          onClick: () => runners.run(entry.action)
        };
  const menu: ContextMenuElement[] = [];
  for (const group of SIDE_VIEW_TITLE_ACTIONS[view].overflow) {
    if (menu.length > 0) menu.push(null);
    for (const entry of group) menu.push(item(entry));
  }
  return menu;
}
