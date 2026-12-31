/* What the strip calls each Tab. A repository's Tab is named by its
 * repository, and — switched to a linked worktree — by the branch checked out
 * there too; a standalone worktree Tab (#516) by its worktree's folder. The
 * branches are those of the worktrees last listed for the Worktrees views,
 * which are listed again as a HEAD moves: no git is asked, nor the disk, as
 * the strip is drawn. */

import path from "node:path";

import { abbrevCommit } from "@ging/core/backend/utils/string";
import type { WorktreeEntry } from "@ging/shared/backend/types";

import type { RepoTabContent, TabPageLike } from "./tabWindow";
import { currentListed } from "./worktreeRemovable";

/** What of a repository's Tab its title is made of. */
export type TitledTab = Pick<
  RepoTabContent<unknown, TabPageLike>,
  "worktree" | "repository" | "standalone"
>;

export type TabTitles = {
  /** The worktrees listed for the Tab on `worktree`, the main one first, as
   *  git spells them. True when that changed what a title may say. */
  listed(worktree: string, entries: readonly WorktreeEntry[]): boolean;
  /** The titles of `tabs`, in their order. `customName` is the name the user
   *  gave a repository, or a worktree of one, if any. */
  of(tabs: readonly TitledTab[], customName: (repo: string) => string | undefined): string[];
};

export function createTabTitles(): TabTitles {
  /** By worktree, what is checked out there: its branch, or a detached HEAD's
   *  commit; and its repository's folder, when that is bare: such a Tab names
   *  as its repository the worktree it was opened on. */
  const known = new Map<string, { checkedOut: string; bare: string | null }>();

  const learn = (worktree: string, entry: WorktreeEntry, bare: string | null): boolean => {
    const checkedOut = entry.branch ?? abbrevCommit(entry.head ?? "");
    const before = known.get(worktree);
    if (before?.checkedOut === checkedOut && before.bare === bare) return false;
    known.set(worktree, { checkedOut, bare });
    return true;
  };

  return {
    listed: (worktree, entries) => {
      const bare = entries[0]?.bare === true ? entries[0].path : null;
      let changed = false;
      for (const entry of entries) {
        if (!entry.bare && learn(entry.path, entry, bare)) changed = true;
      }
      // The Tab may spell its own otherwise than git does (a link, say).
      const own = currentListed(entries, worktree);
      const entry = entries.find((one) => one.path === own);
      if (own !== worktree && entry !== undefined && learn(worktree, entry, bare)) changed = true;
      return changed;
    },
    of: (tabs, customName) => {
      const repoName = ({ worktree, repository }: TitledTab) =>
        customName(repository) || path.basename(known.get(worktree)?.bare ?? repository);
      const titles = tabs.map((tab) => {
        const { worktree, repository, standalone } = tab;
        const folder = path.basename(worktree);
        if (standalone) return folder;
        const named = customName(worktree);
        if (named) return named;
        if (worktree === repository) return folder;
        // Not listed yet: its folder tells it apart meanwhile.
        return `${repoName(tab)} ${known.get(worktree)?.checkedOut || folder}`;
      });
      // Worktrees of several repositories may be in folders named alike — one
      // task's, say: those are named by their repository too.
      return titles.map((title, i) => {
        const alike = titles.some((other, j) => j !== i && other === title);
        const name = repoName(tabs[i]);
        return tabs[i].standalone && alike && name !== title ? `${name} ${title}` : title;
      });
    }
  };
}
