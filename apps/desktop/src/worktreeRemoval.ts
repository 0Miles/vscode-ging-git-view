/* Removing a worktree from a repository's Tab (#510): core's
 * `WorktreeRemoval`, with the window's Tabs letting go of the worktree before
 * git runs. The Tab that asked, on that worktree, goes back to its main
 * worktree; a standalone worktree Tab on it (#516) is closed — and opened
 * again behind the others when the worktree stays. Either way, what showed
 * the worktree is disposed of, its watchers stopped first (graphInstance.ts),
 * before git runs.
 *
 * Asked and said in the Tab that asked: in whichever page it shows at the
 * time, the main worktree's once it has gone back there. */

import type {
  WorktreeRemoval,
  WorktreeRemovalOutcome,
  WorktreeRemovalRequest
} from "@ging/core/extension/worktreeRemoval";
import type { HostLogger, L10n } from "@ging/core/host/ports";

import type { Tab } from "./tabs";
import { isRepoTab, type TabContent, type TabPageLike, type TabWindow } from "./tabWindow";

type Prompting = WorktreeRemovalRequest["prompts"];

export type WorktreeRemoverDeps<V, P extends TabPageLike, W extends TabPageLike = P> = {
  /** The window's Tabs; null once the window is gone. */
  window(): TabWindow<V, P, W> | null;
  removal: Pick<WorktreeRemoval, "remove">;
  /** Where `tab` asks now: its page's prompts; null for a page with none. */
  promptsOf(tab: Tab<TabContent<V, P, W>>): Prompting | null;
  /** Whether a prompt of `tab`'s waits for an answer. */
  asking(tab: Tab<TabContent<V, P, W>>): boolean;
  /** `tab`'s graph and side views read the repository again. */
  refresh(tab: Tab<TabContent<V, P, W>>): void;
  /** Show `folder` in the system's file manager. */
  reveal(folder: string): void;
  l10n: L10n;
  logger: Pick<HostLogger, "log" | "logError">;
};

export type WorktreeRemover = {
  /**
   * Remove `worktree`, a linked worktree of the repository Tab `id` is on, as
   * its Worktrees view listed it, git run in `main` — the main worktree as
   * listed. `signal` aborts once the page that asked is gone. Resolves to
   * what came of it, or null when it was not started: no such Tab; the
   * Tab showing the worktree waits for an answer, which letting go of it
   * would drop; or — the Tab's own worktree — another Tab shows the main
   * worktree it would go back to, which is said.
   */
  remove(
    id: number,
    worktree: string,
    main: string,
    signal: AbortSignal
  ): Promise<WorktreeRemovalOutcome | null>;
};

export function createWorktreeRemover<V, P extends TabPageLike, W extends TabPageLike = P>(
  deps: WorktreeRemoverDeps<V, P, W>
): WorktreeRemover {
  return {
    async remove(id, listed, main, signal) {
      const window = deps.window();
      /** The repositories' Tabs: a new tab shows no worktree (#501). */
      const repoTabs = () => window?.tabs.list().filter(isRepoTab) ?? [];
      const tab = repoTabs().find((t) => t.id === id);
      if (window === null || tab === undefined || tab.content.standalone) return null;
      // As the Tabs spell it: a working tree is in one Tab at a time.
      const worktree = window.resolve(listed);
      /** The standalone worktree Tab on it, if any (#516). */
      const holder = () =>
        repoTabs().find((t) => t !== tab && t.content.worktree === worktree) ?? null;
      const current = tab.content.worktree === worktree;
      const shownIn = current ? tab : holder();
      if (shownIn !== null && deps.asking(shownIn)) {
        deps.logger.log(`worktree.remove: the Tab on ${worktree} waits for an answer, kept`);
        return null;
      }
      /** The Tab that asked, while it is open. */
      const asker = () => (window.tabs.list().includes(tab) ? tab : null);
      const promptsNow = () => {
        const open = asker();
        return open === null ? null : deps.promptsOf(open);
      };
      const prompts: Prompting = {
        choose: async (message, options) =>
          (await promptsNow()?.choose(message, options)) ?? undefined,
        showError: async (message, ...actions) => {
          const now = promptsNow();
          if (now === null) {
            deps.logger.logError(`worktree.remove: ${message}`);
            return undefined;
          }
          return now.showError(message, ...actions);
        }
      };
      /** The Tab's own worktree, with another Tab on the main worktree: it
       *  cannot go back there (a working tree is in one Tab at a time), so
       *  nothing is removed — said in the Tab that asked. */
      const mainHeldElsewhere = () => {
        const shownMain = window.resolve(main);
        if (!current || !repoTabs().some((t) => t !== tab && t.content.worktree === shownMain)) {
          return false;
        }
        deps.logger.log(`worktree.remove: ${shownMain} is shown in another Tab, ${worktree} kept`);
        void prompts.showError(deps.l10n.t("desktop.worktree.cannotRemove.mainElsewhere"));
        return true;
      };
      if (mainHeldElsewhere()) return null;
      /** The standalone worktree Tab closed to let go of the worktree. */
      let closed: { repository: string } | null = null;
      return deps.removal.remove({
        repo: main,
        worktree: listed,
        prompts,
        leaving: { switchBack: current, closeTab: holder() !== null },
        signal,
        release: async () => {
          // Opened there while the user was asked.
          if (mainHeldElsewhere()) return false;
          if (
            current &&
            (await window.switchWorktree(tab.id, window.resolve(main))) !== "switched"
          ) {
            deps.logger.log(
              `worktree.remove: the Tab on ${worktree} stayed there, nothing removed`
            );
            return false;
          }
          const other = holder();
          if (other !== null) {
            closed = { repository: other.content.repository };
            window.tabs.close(other.id);
          }
          return true;
        },
        reopen: () => {
          if (closed === null || window.tabs.disposed()) return;
          window
            .openStandalone(worktree, closed.repository, { background: true })
            .catch((e: unknown) =>
              deps.logger.logError(
                `worktree.remove: opening ${worktree} again failed: ${String(e)}`
              )
            );
        },
        reveal: deps.reveal,
        refresh: () => {
          const open = asker();
          if (open !== null) deps.refresh(open);
        }
      });
    }
  };
}
