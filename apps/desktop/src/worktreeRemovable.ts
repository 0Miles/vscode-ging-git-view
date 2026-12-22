/* Whether a worktree can be removed now (#510, #620): the one rule the
 * Worktrees view greys Remove out by and the remover (worktreeRemoval.ts)
 * refuses by, before it asks and again as the Tabs let go of the worktree.
 * It reads the Tabs' state — which waits for an answer, which shows the main
 * worktree — so it is the desktop's, not core's. */

import { repoContainingPath, resolveToKnownRepo } from "@ging/core/backend/utils/repoMatch";
import type { L10n } from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";

import { isRepoTab, type RepoTab, type TabPageLike, type TabWindow } from "./tabWindow";

/** Why a worktree cannot be removed now. */
export type CannotRemove = "main" | "locked" | "asking" | "noMain" | "mainElsewhere";

/** What the rule asks of the Tabs. */
export type RemovableTabs = {
  /** Whether a Tab showing the worktree at `path` — or a folder in it —
   *  waits for an answer to one of its prompts (`tabAskingOn`). */
  asking(path: string): boolean;
  /** Whether a Tab other than the one asking shows the worktree at `path`. */
  shownElsewhere(path: string): boolean;
};

/**
 * Why the worktree listed `at` in `listed` — git's listing, the main one
 * first — cannot be removed now, or null when it can. `current` is the
 * asking Tab's own worktree as listed, or null when none of them is: the
 * entry is its own when `current` is it or a worktree nested in its folder,
 * since the Tab then goes back to the main worktree before git runs.
 *
 * Refused: the main worktree; a locked one, git refusing it; one whose Tab
 * waits for an answer, which closing or switching that Tab would drop; the
 * Tab's own when there is no main working tree to go back to (a bare
 * repository), or when another Tab shows it — a working tree is in one Tab
 * at a time, so this one could not go back to it.
 */
export function cannotRemove(
  listed: readonly WorktreeEntry[],
  at: number,
  current: string | null,
  tabs: RemovableTabs
): CannotRemove | null {
  const entry = listed[at];
  if (at === 0) return "main";
  if (entry.locked) return "locked";
  if (tabs.asking(entry.path)) return "asking";
  const own = current !== null && repoContainingPath(current, [entry.path]) !== null;
  if (own && (listed[0]?.bare ?? true)) return "noMain";
  if (own && tabs.shownElsewhere(listed[0].path)) return "mainElsewhere";
  return null;
}

/** The worktree in `listed` that is `repo`, a Tab's own: its path spelled as
 *  git lists it, or — spelled otherwise (a link, say) — the same folder; null
 *  when none is. What `cannotRemove` takes as `current`. */
export function currentListed(listed: readonly WorktreeEntry[], repo: string): string | null {
  if (listed.some((entry) => entry.path === repo)) return repo;
  return resolveToKnownRepo(
    repo,
    listed.map((entry) => entry.path)
  );
}

const MESSAGE_KEY: Record<CannotRemove, string> = {
  main: "desktop.worktree.cannotRemove.main",
  locked: "desktop.worktree.cannotRemove.locked",
  asking: "desktop.worktree.cannotRemove.asking",
  noMain: "desktop.worktree.cannotRemove.noMain",
  mainElsewhere: "desktop.worktree.cannotRemove.mainElsewhere"
};

/** What the user is told of `why`. */
export function cannotRemoveMessage(l10n: L10n, why: CannotRemove): string {
  return l10n.t(MESSAGE_KEY[why]);
}

/**
 * The Tab showing `worktree`, or a folder in it — a repository nested there
 * (#619) — that waits for an answer, `asking` telling of each Tab; undefined
 * when none does. `worktree` may be spelled any way the window resolves (a
 * symlink, say). The one answer the Worktrees view's `asking` and the
 * remover's checks both give (#620).
 */
export function tabAskingOn<V, P extends TabPageLike, W extends TabPageLike>(
  window: Pick<TabWindow<V, P, W>, "tabs" | "resolve">,
  worktree: string,
  asking: (tab: RepoTab<V, P>) => boolean
): RepoTab<V, P> | undefined {
  const shown = window.resolve(worktree);
  return window.tabs
    .list()
    .filter(isRepoTab)
    .find((tab) => repoContainingPath(tab.content.worktree, [shown]) !== null && asking(tab));
}
