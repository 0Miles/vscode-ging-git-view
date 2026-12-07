import type {
  GitCommitDetails,
  GitCommitNode,
  GitFileChange,
  GitResetMode,
  SelectionDiff
} from "@ging/shared/backend/types";
import * as GG from "@ging/shared/types";

import type { SvgIconName } from "./utils/icons";

declare global {
  function acquireVsCodeApi(): {
    // The real VS Code API yields undefined when no state was saved; tests'
    // mock yields null. Treat both as "no saved state".
    getState(): WebViewState | null | undefined;
    postMessage(message: GG.RequestMessage): void;
    setState(state: WebViewState): void;
  };

  var viewState: GG.GitGraphViewState;

  interface Config {
    autoCenterCommitDetailsView: boolean;
    commitDetailsViewLocation: "Inline" | "Docked to Bottom";
    branchLabelsAlignedToGraph: boolean;
    tagLabelsRightAligned: boolean;
    combineLocalAndRemoteBranchLabels: boolean;
    dialogDeleteBranchForceDelete: boolean;
    dialogCherryPickNoCommit: boolean;
    dialogAddTagType: "annotated" | "lightweight";
    dialogCreateBranchCheckOut: boolean;
    dialogMergeNoFastForward: boolean;
    dialogMergeSquash: boolean;
    dialogResetMode: GitResetMode;
    customBranchGlobPatterns: { name: string; glob: string }[];
    customEmojiShortcodeMappings: { [code: string]: string };
    enhancedAccessibility: boolean;
    fetchAvatars: boolean;
    fileTreeCompactFolders: boolean;
    fileViewType: "File Tree" | "File List";
    graphColours: string[];
    graphStyle: "rounded" | "angular";
    grid: { x: number; y: number; offsetX: number; offsetY: number; expandY: number };
    initialLoadCommits: number;
    loadMoreAutomatically: boolean;
    loadMoreCount: number;
    markdown: boolean;
    issueLinkingRegex: string;
    issueLinkingUrl: string;
    muteCommitsNotAncestorsOfHead: boolean;
    muteMergeCommits: boolean;
    onLoadScrollToHead: boolean;
    showCurrentBranchByDefault: boolean;
    uncommittedChangesAtHead: boolean;
    showSpecificBranches: string[];
    showRemoteBranches: boolean;
    showTags: boolean;
    /** Whether extension-run git commands sign the commits they create — the
     *  `-S` the rebase dialog's command preview has to account for. */
    signCommits: boolean;
  }

  interface ContextMenuItem {
    /**
     * Rendered into the menu's innerHTML WITHOUT escaping — that is how the
     * ELLIPSIS entity ("&#8230;") comes out as "…". Every title must therefore
     * be trusted text (l10n strings and known-safe fragments), never a ref
     * name, commit message, or any other repository-controlled data.
     */
    title: string;
    onClick: () => void;
    /** When false, the item is hidden (contextMenuActionsVisibility). */
    visible?: boolean;
    /**
     * Icon drawn in the item's leading gutter. Omit where no glyph honestly
     * fits the action — a misleading icon costs more than a blank slot, and
     * the label still starts at the same x either way.
     */
    icon?: SvgIconName;
    /**
     * Renders a checkmark in that same gutter and marks the item up as a
     * `menuitemcheckbox`. Mutually exclusive with `icon` in practice: the
     * toggling menus (column visibility, commit ordering) carry no icons.
     */
    checked?: boolean;
    /** Shown but greyed out, and does nothing when chosen: an action that
     *  does not apply to this target now, said so in place (#506). */
    disabled?: boolean;
    /** Plain text shown on hover: why it is greyed out, say (#516). Escaped
     *  where drawn, unlike `title`. */
    tooltip?: string;
  }

  type ContextMenuElement = ContextMenuItem | null;

  interface DialogTextInput {
    type: "text";
    name: string;
    default: string;
    placeholder: string | null;
  }
  interface DialogTextRefInput {
    type: "text-ref";
    name: string;
    default: string;
  }
  interface DialogSelectInput {
    type: "select";
    name: string;
    options: { name: string; value: string }[];
    default: string;
    /** When true, this option is included in the dialog's "Remember my choice"
     *  memory. Ignored unless the dialog is opened with a rememberKey. */
    remember?: boolean;
  }
  interface DialogCheckboxInput {
    type: "checkbox";
    name: string;
    value: boolean;
    /** See DialogSelectInput.remember. */
    remember?: boolean;
  }
  type DialogInput = DialogTextInput | DialogTextRefInput | DialogSelectInput | DialogCheckboxInput;
  /** Inputs `showFormDialog` folds under a disclosure, collapsed when the form
   *  opens. Folding only hides them: their values count whether the section is
   *  open or not, and reach the form's answer apart from its own. They are
   *  never remembered: "Remember my choice" sits above the section and is
   *  about the choices every use of the dialog makes, and these are the ones a
   *  single use makes. */
  interface DialogAdvancedSection {
    /** The disclosure's label. */
    summary: string;
    inputs: DialogInput[];
  }
  /** A form's live account of what submitting it now would do, as HTML: the
   *  Push dialog's "feature → origin/feature" (#304). Given what `actioned`
   *  would be given at this moment — the form's values and the advanced
   *  section's — so a caller can derive both from one reading and the two
   *  cannot disagree. Anything taken from the user or the repo is the caller's
   *  to escape. */
  type DialogFormPreview = (values: string[], advanced: string[]) => string;
  type DialogInputValue = string | boolean;

  /** The commit selection (#552, ADR-0037): a set of commit rows, by hash.
   *  `anchor` is the row of the last click or CTRL/CMD + click, which a Shift +
   *  click ranges from; `primary` is the row of the last plain click, which the
   *  Commit Details View hangs under while it is selected. See
   *  `commitSelection.ts`. */
  interface CommitSelection {
    hashes: string[];
    anchor: string | null;
    primary: string | null;
  }

  /** The Commit Details View: the row it hangs under, and what it shows there.
   *  Which commits it shows is the selection's to say ({@link CommitSelection});
   *  this is the view drawn from it. */
  interface ExpandedCommit {
    id: number;
    hash: string;
    srcElem: HTMLElement | null;
    commitDetails: GitCommitDetails | null;
    fileTree: GitFolder | null;
    /** When more than one commit is selected: the selected commits, top to
     *  bottom on screen, and — once the host has answered — the diff of the
     *  selection itself (#553). NULL otherwise. */
    compareHashes: string[] | null;
    comparison: SelectionDiff | null;
  }

  interface GitFile {
    type: "file";
    name: string;
    index: number;
  }

  interface GitFolder {
    type: "folder";
    name: string;
    folderPath: string;
    /** Child folders/files keyed by path segment; a Map keeps insertion order. */
    children: Map<string, GitFolderOrFile>;
    open: boolean;
  }

  type GitFolderOrFile = GitFolder | GitFile;

  /** JSON-safe form of GitFolder as persisted in WebViewState: vscode.setState
   *  JSON-serializes the state, which would collapse a Map to {}. */
  interface SerializedGitFolder {
    type: "folder";
    name: string;
    folderPath: string;
    children: (SerializedGitFolder | GitFile)[];
    open: boolean;
  }

  /** ExpandedCommit as persisted in WebViewState: DOM references are dropped
   *  (they are re-bound to the freshly rendered rows on restore) and the file
   *  tree is stored in its serialized form. */
  interface SerializedExpandedCommit extends Omit<
    ExpandedCommit,
    "srcElem" | "fileTree" | "compareHashes" | "comparison"
  > {
    fileTree: SerializedGitFolder | null;
    /** Absent in states saved before the selection's own diff (#553). */
    compareHashes?: string[] | null;
    comparison?: SelectionDiff | null;
    /** Saved before the selection's own diff (#553): the two ends of the
     *  comparison of the bottommost and topmost selected commits, and its
     *  files. Never read: such a state asks the host again. */
    compareFromHash?: string | null;
    compareToHash?: string | null;
    compareFileChanges?: GitFileChange[] | null;
    /** Saved before the selection was a set (#552): the second of the two
     *  CTRL-compared commits. Read only to restore such a state as the
     *  selection of both; never written. */
    compareWithHash?: string | null;
  }

  interface Point {
    x: number;
    y: number;
  }
  interface Line {
    p1: Point;
    p2: Point;
    lockedFirst: boolean; // TRUE => The line is locked to p1, FALSE => The line is locked to p2
  }

  interface Pixel {
    x: number;
    y: number;
  }
  interface PlacedLine {
    p1: Pixel;
    p2: Pixel;
    isCommitted: boolean;
    lockedFirst: boolean; // TRUE => The line is locked to p1, FALSE => The line is locked to p2
  }

  type AvatarImageCollection = { [email: string]: string };

  interface WebViewState {
    gitRepos: GG.GitRepoSet;
    gitBranches: string[];
    gitBranchHead: string | null;
    // Optional: absent in states saved before merged branches were dimmed.
    dimmedBranches?: string[];
    // Optional: absent in states saved before worktree-held branches were
    // marked (#508).
    checkedOutElsewhere?: Record<string, string>;
    // Optional: absent in states saved by versions that didn't persist remotes.
    remotes?: string[];
    pushDefault?: string | null;
    commits: GitCommitNode[];
    commitHead: string | null;
    avatars: AvatarImageCollection;
    currentBranches: string[] | null;
    currentRepo: string;
    moreCommitsAvailable: boolean;
    // Optional: absent in states saved before the graph drew first-parent
    // loads on their own terms (#205); absent reads as every parent followed.
    onlyFollowFirstParent?: boolean;
    maxCommits: number;
    showRemoteBranches: boolean;
    expandedCommit: SerializedExpandedCommit | null;
    // Optional: absent in states saved before the selection was a set (#552);
    // such a state is restored from `expandedCommit` instead.
    selection?: CommitSelection;
    columnVisibility: { date: boolean; author: boolean; commit: boolean };
    alwaysAcceptCheckoutCommit: boolean;
  }
}

export as namespace GG;
export = GG;
