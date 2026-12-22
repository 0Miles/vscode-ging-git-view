import type { GitRepoState } from "@ging/shared/types";

/**
 * What one title action is drawn as and runs, in one state.
 *
 * - `command`: the VS Code command (`apps/vscode/package.json`), or `null`
 *   where VS Code has none — the action is the desktop page's alone.
 * - `icon`: a codicon name as VS Code spells it. package.json gives the
 *   command `$(<icon>)`, or the extension's own `resources/icons/<icon>-light.svg`
 *   / `-dark.svg` pair where it draws one itself (`cloud`, `cloud-slash`).
 *   The desktop page maps each name to one of its SVGs.
 * - `title`: the key of the desktop page's words for it (`SideViewStrings`).
 *   VS Code's words are the command's own title.
 */
type TitleCommand = { readonly command: string | null; readonly icon: string };
type TitleFace = TitleCommand & { readonly title: string };

/** An action with one face. */
type PlainItem = { readonly action: string } & TitleFace;

/**
 * A two-state action: it reads `field` of the repo's state (the desktop
 * page's `toggles`) and, in VS Code, the `contextKey` the extension sets from
 * the same field. `on` is what it is while the field is true, `off` while it
 * is false. VS Code spells a toggle as two rows with the same group and
 * order, one under `<contextKey>` and one under `!<contextKey>`.
 */
type ToggleBase = {
  readonly action: string;
  readonly field: keyof GitRepoState;
  readonly contextKey: string | null;
};

/** A toggle button: it swaps its icon and words with its state, named for
 *  what a click does (the remote-branches cloud). */
type ButtonToggle = ToggleBase & { readonly on: TitleFace; readonly off: TitleFace };

/** A toggle in the "…" menu. VS Code swaps the row's words (Show / Hide);
 *  the desktop page draws one item, `title`, checked while the field is true. */
type MenuToggle = ToggleBase & {
  readonly title: string;
  readonly on: TitleCommand;
  readonly off: TitleCommand;
};

type TitleView = {
  /** The VS Code view id, or `null` for a view only the desktop app has. */
  readonly vscodeView: string | null;
  /** The buttons, in order: VS Code's `navigation` group. */
  readonly buttons: readonly (PlainItem | ButtonToggle)[];
  /** The "…" menu, as groups in order, a divider between two: VS Code's
   *  other groups, sorted by name as VS Code sorts them. The desktop page
   *  draws its "…" button only when this is not empty, as VS Code does. */
  readonly overflow: readonly (readonly (PlainItem | MenuToggle)[])[];
};

/**
 * The side views' title actions — the buttons on each view's heading and its
 * "…" menu — declared once for both hosts (ADR-0010, its addendum on title actions).
 *
 * The desktop page draws its headings from this (sideViews.ts, titleActions.ts);
 * VS Code's are package.json's `view/title` rows, hand-written because the
 * manifest is static, and sideViewTitleConsistency.test.ts holds them to it:
 * the commands, their order, which are buttons and which are in "…", the
 * toggles' when-clause pairs, and the commands' icons.
 */
export const SIDE_VIEW_TITLE_ACTIONS = {
  branches: {
    vscodeView: "ging-git-view.branches",
    buttons: [
      {
        action: "showAll",
        command: "ging-git-view.branches.showAll",
        icon: "checklist",
        title: "showAll"
      },
      {
        action: "refresh",
        command: "ging-git-view.branches.refresh",
        icon: "refresh",
        title: "refresh"
      },
      {
        action: "toggleRemoteBranches",
        field: "showRemoteBranches",
        contextKey: "ging-git-view.branchView.showingRemote",
        on: {
          command: "ging-git-view.branches.hideRemoteBranches",
          icon: "cloud",
          title: "hideRemoteBranches"
        },
        off: {
          command: "ging-git-view.branches.showRemoteBranches",
          icon: "cloud-slash",
          title: "showRemoteBranches"
        }
      },
      {
        action: "collapseAll",
        command: "ging-git-view.branches.collapseAll",
        icon: "collapse-all",
        title: "collapseAll"
      },
      {
        action: "search",
        command: "ging-git-view.branches.search",
        icon: "search",
        title: "search"
      }
    ],
    overflow: [
      [
        {
          action: "toggleInactiveBranches",
          field: "showInactiveBranches",
          contextKey: "ging-git-view.branchView.showingInactive",
          title: "showInactive",
          on: { command: "ging-git-view.branches.hideInactive", icon: "history" },
          off: { command: "ging-git-view.branches.showInactive", icon: "history" }
        },
        {
          action: "toggleMergedBranches",
          field: "showMergedBranches",
          contextKey: "ging-git-view.branchView.showingMerged",
          title: "showMerged",
          on: { command: "ging-git-view.branches.hideMerged", icon: "git-merge" },
          off: { command: "ging-git-view.branches.showMerged", icon: "git-merge" }
        }
      ],
      [
        {
          action: "cleanup",
          command: "ging-git-view.branches.cleanup",
          icon: "trash",
          title: "cleanup"
        },
        {
          action: "viewReflog",
          command: "ging-git-view.viewReflog",
          icon: "history",
          title: "viewReflog"
        }
      ]
    ]
  },
  remotes: {
    vscodeView: "ging-git-view.remotes",
    buttons: [
      {
        action: "addRemote",
        command: "ging-git-view.remotes.add",
        icon: "add",
        title: "addRemote"
      },
      {
        action: "refresh",
        command: "ging-git-view.remotes.refresh",
        icon: "refresh",
        title: "refresh"
      }
    ],
    overflow: [
      [
        {
          action: "managePullRequestProviders",
          command: "ging-git-view.managePullRequestProviders",
          icon: "git-pull-request",
          title: "managePullRequestProviders"
        }
      ]
    ]
  },
  stashes: {
    vscodeView: "ging-git-view.stash",
    buttons: [
      {
        action: "refresh",
        command: "ging-git-view.stash.refresh",
        icon: "refresh",
        title: "refresh"
      }
    ],
    overflow: []
  },
  worktrees: {
    vscodeView: null,
    buttons: [
      { action: "addWorktree", command: null, icon: "add", title: "addWorktree" },
      { action: "pruneWorktrees", command: null, icon: "trash", title: "pruneWorktrees" },
      { action: "cleanUpWorktrees", command: null, icon: "checklist", title: "cleanUpWorktrees" },
      { action: "refresh", command: null, icon: "refresh", title: "refresh" }
    ],
    overflow: []
  }
} as const satisfies Record<string, TitleView>;

type Views = typeof SIDE_VIEW_TITLE_ACTIONS;

/** A side view that has title actions. */
export type SideViewName = keyof Views;

/** A button of any view. */
export type TitleButton = Views[SideViewName]["buttons"][number];
/** An item of any view's "…" menu. */
export type TitleMenuItem = Views[SideViewName]["overflow"][number][number];
type AnyItem = TitleButton | TitleMenuItem;

/** Every title action, by its id. One id is one handler: `refresh` is the
 *  same request in every view that has it. */
export type TitleAction = AnyItem["action"];
/** The actions that are not toggles: each runs its own handler. A toggle
 *  runs none of its own — it flips its `field`. */
export type PlainTitleAction = Exclude<AnyItem, { field: string }>["action"];
/** A repo-state field some toggle reads. */
export type TitleToggleField = Extract<AnyItem, { field: string }>["field"];

/** Every icon some title action declares, in either state. */
export type TitleIcon =
  | Exclude<AnyItem, { field: string }>["icon"]
  | Extract<AnyItem, { field: string }>["on" | "off"]["icon"];

/** Every key of the desktop page's words a title action reads. */
export type TitleWords =
  | Exclude<AnyItem, { field: string }>["title"]
  | Extract<TitleButton, { field: string }>["on" | "off"]["title"]
  | Extract<TitleMenuItem, { field: string }>["title"];
