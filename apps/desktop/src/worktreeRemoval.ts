/* Removing a worktree from a repository's Tab (#510): core's
 * `WorktreeRemoval`, with the window's Tabs letting go of the worktree before
 * git runs. The Tab that asked, on that worktree, goes back to its main
 * worktree; any other Tab on it — a standalone worktree Tab (#516), or one on
 * a repository nested in its folder (#619) — is closed, and opened again
 * behind the others when the worktree stays. Either way, what showed the
 * worktree is disposed of, its watchers stopped first (graphInstance.ts),
 * before git runs.
 *
 * As the window lets go of any Tab (#619): the switch back in turn with its
 * other opens and switches, a busy Tab closed only once the user says so
 * (`TabWindow.close`), and only the Tabs the question said — one opened on
 * the worktree meanwhile, or one that waits for an answer by then, keeps it.
 *
 * Refused, before it asks and again as the Tabs let go of the worktree, by
 * the rule the Worktrees view greys Remove out by (worktreeRemovable.ts).
 *
 * Asked and said in the Tab that asked: in whichever page it shows at the
 * time, the main worktree's once it has gone back there. */

import { repoContainingPath } from "@ging/core/backend/utils/repoMatch";
import type {
  WorktreeRemoval,
  WorktreeRemovalOutcome,
  WorktreeRemovalRequest
} from "@ging/core/extension/worktreeRemoval";
import type { HostLogger, L10n } from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";

import type { Tab } from "./tabs";
import {
  isRefusal,
  isRepoTab,
  type TabContent,
  type TabPageLike,
  type TabWindow
} from "./tabWindow";
import { refusedMessage } from "./worktreeRefused";
import {
  cannotRemove,
  cannotRemoveMessage,
  tabAskingOn,
  type CannotRemove
} from "./worktreeRemovable";

type Prompting = WorktreeRemovalRequest["prompts"];

export type WorktreeRemoverDeps<V, P extends TabPageLike, W extends TabPageLike = P> = {
  /** The window's Tabs; null once the window is gone. */
  window(): TabWindow<V, P, W> | null;
  removal: Pick<WorktreeRemoval, "remove">;
  /** Where `tab` asks now: its page's prompts; null for a page with none. */
  promptsOf(tab: Tab<TabContent<V, P, W>>): Prompting | null;
  /** Whether a prompt of `tab`'s waits for an answer: what `tabAskingOn`
   *  asks of each Tab. */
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
   * its Worktrees view listed it in `listed` — git's listing, the main
   * worktree first, git run there (a bare repository's folder included).
   * `signal` aborts once the page that asked is gone. Resolves to what came
   * of it, or null when it was not started: no such Tab; `worktree` not in
   * `listed`; or the rule the view greys Remove out by refuses it
   * (`cannotRemove`), which is said in the Tab that asked — but for a Tab
   * waiting for an answer, which letting go of the worktree would drop.
   */
  remove(
    id: number,
    worktree: string,
    listed: readonly WorktreeEntry[],
    signal: AbortSignal
  ): Promise<WorktreeRemovalOutcome | null>;
};

export function createWorktreeRemover<V, P extends TabPageLike, W extends TabPageLike = P>(
  deps: WorktreeRemoverDeps<V, P, W>
): WorktreeRemover {
  return {
    async remove(id, path, listed, signal) {
      const window = deps.window();
      /** The repositories' Tabs: a new tab shows no worktree (#501). */
      const repoTabs = () => window?.tabs.list().filter(isRepoTab) ?? [];
      const tab = repoTabs().find((t) => t.id === id);
      if (window === null || tab === undefined || tab.content.standalone) return null;
      const at = listed.findIndex((entry) => entry.path === path);
      if (at === -1) {
        deps.logger.log(`worktree.remove: ${path} is not among the worktrees listed, kept`);
        return null;
      }
      const main = listed[0].path;
      // As the Tabs spell it: a working tree is in one Tab at a time.
      const worktree = window.resolve(path);
      /** The Tabs on the worktree, or on a folder in it — a repository
       *  nested there (#619): what lets go of it before git runs. */
      const onWorktree = () =>
        repoTabs().filter((t) => repoContainingPath(t.content.worktree, [worktree]) !== null);
      /** The Tab that asked shows the worktree, or a worktree nested in its
       *  folder: it goes back to the main worktree before git runs. */
      const current = repoContainingPath(tab.content.worktree, [worktree]) !== null;
      /** The Tabs the question says let go of it: the ones on it now. */
      const said = onWorktree();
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
      /** Why the worktree cannot be removed now, by the rule the Worktrees
       *  view greys Remove out by (#620): the Tab that asked showing it as
       *  listed now — none once it has gone back to the main worktree — and
       *  a Tab other than `except` waiting for an answer. */
      const refusal = (except: Tab<TabContent<V, P, W>> | null) =>
        cannotRemove(
          listed,
          at,
          listed.find((entry) => window.resolve(entry.path) === tab.content.worktree)?.path ?? null,
          {
            asking: (folder) =>
              tabAskingOn(window, folder, (t) => t !== except && deps.asking(t)) !== undefined,
            shownElsewhere: (folder) => {
              const shown = window.resolve(folder);
              return repoTabs().some((t) => t !== tab && t.content.worktree === shown);
            }
          }
        );
      /** Nothing removed, for `why`: said in the Tab that asked — but for a
       *  Tab waiting for an answer, a question over which is not asked. */
      const refuse = (why: CannotRemove) => {
        deps.logger.log(`worktree.remove: ${worktree} kept: ${why}`);
        if (why !== "asking") void prompts.showError(cannotRemoveMessage(deps.l10n, why));
      };
      const refusedFirst = refusal(null);
      if (refusedFirst !== null) {
        refuse(refusedFirst);
        return null;
      }
      /** Whether the worktree cannot be let go of as the question said: a
       *  Tab on it it did not say — opened while the user was asked — which
       *  is said; or the rule refuses it by now (`refusal`), the Tab that
       *  asked left out of the Tabs that may wait for an answer. */
      const refused = () => {
        const unsaid = onWorktree().find((t) => !said.includes(t));
        if (unsaid !== undefined) {
          deps.logger.log(
            `worktree.remove: ${unsaid.content.worktree} was opened in a Tab meanwhile, ${worktree} kept`
          );
          void prompts.showError(
            deps.l10n.t("desktop.worktree.cannotRemove.openedMeanwhile", worktree)
          );
          return true;
        }
        const why = refusal(tab);
        if (why === null) return false;
        refuse(why);
        return true;
      };
      /** The Tabs closed to let go of the worktree, as they were. */
      const closed: { worktree: string; repository: string; standalone: boolean }[] = [];
      /** Open the Tabs closed again, behind the others, in their order. */
      const openAgain = () => {
        const again = closed.splice(0);
        if (window.tabs.disposed()) return;
        for (const was of again) {
          const opening = was.standalone
            ? window.openStandalone(was.worktree, was.repository, { background: true })
            : window.openRepo(was.worktree, { background: true });
          opening.then(
            (opened) => {
              // Not one to show now, by the Tab's checks (#610).
              if (isRefusal(opened)) {
                deps.logger.logError(
                  `worktree.remove: ${was.worktree} not opened again: ${opened.unusable}`
                );
              }
            },
            (e: unknown) =>
              deps.logger.logError(
                `worktree.remove: opening ${was.worktree} again failed: ${String(e)}`
              )
          );
        }
      };
      return deps.removal.remove({
        repo: main,
        worktree: path,
        prompts,
        leaving: { switchBack: current, closeTab: said.some((t) => t !== tab) },
        signal,
        release: async () => {
          // In turn with the opens and switches asked before (#619): one on
          // the main worktree, or on this one, is in the Tabs by then — once
          // git has told it a worktree to show (#610).
          await window.settled();
          if (refused()) return false;
          if (current) {
            const switched = await window.switchWorktree(tab.id, window.resolve(main));
            if (switched === "elsewhere") {
              refuse("mainElsewhere");
              return false;
            }
            // The main worktree no working tree of the repository to show
            // now: said by why, as the Worktrees view says it (#610).
            if (isRefusal(switched)) {
              deps.logger.log(
                `worktree.remove: cannot go back to ${main}: ${switched.unusable}, ${worktree} kept`
              );
              void prompts.showError(refusedMessage(deps.l10n, main, switched, "switch"));
              return false;
            }
            if (switched !== "switched") {
              deps.logger.log(
                `worktree.remove: the Tab on ${worktree} stayed there, nothing removed`
              );
              return false;
            }
          }
          if (refused()) return false;
          for (const other of onWorktree().filter((t) => t !== tab)) {
            // Closed meanwhile: nothing to let go of.
            if (!window.tabs.list().includes(other)) continue;
            // Opened on it, or waiting for an answer, since the user was
            // asked about closing another: closing it would drop the question.
            if (refused()) {
              openAgain();
              return false;
            }
            const was = {
              worktree: other.content.worktree,
              repository: other.content.repository,
              standalone: other.content.standalone
            };
            // eslint-disable-next-line no-await-in-loop -- one at a time: each may ask the user
            if (await window.close(other.id)) closed.push(was);
            else if (window.tabs.list().includes(other)) {
              deps.logger.log(
                `worktree.remove: the Tab on ${was.worktree} stayed open, ${worktree} kept`
              );
              openAgain();
              return false;
            }
          }
          // Opened on it while the user was asked about closing one.
          if (refused()) {
            openAgain();
            return false;
          }
          return true;
        },
        reopen: openAgain,
        reveal: deps.reveal,
        refresh: () => {
          const open = asker();
          if (open !== null) deps.refresh(open);
        }
      });
    }
  };
}
