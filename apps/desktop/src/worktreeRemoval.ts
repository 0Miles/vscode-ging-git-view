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
 * time, the main worktree's once it has gone back there.
 *
 * A batch (`removeMany`, #758) — the rows the user ticked, asked for once —
 * lets go of each worktree the same way, right before it goes, the rule
 * checked again against git's list as it is then: nothing is asked or said
 * of a row, what came of each is returned. The Tab that asked goes back to
 * the main worktree for the row it shows, which is once. As nothing is
 * asked of a row, the Tab that asked is refused by like any other while it
 * waits for an answer; and a Tab the batch closed for a row and made again
 * is one the user said yes to letting go of, for a later row, while it shows
 * the worktree it was made on — not one the open found there already. A
 * row's worktree with another commit checked out than when the user was shown
 * it is skipped while no branch keeps the commit (`headMoved`, #780). */

import { repoContainingPath } from "@ging/core/backend/utils/repoMatch";
import type {
  WorktreeBatchItem,
  WorktreeBatchOutcome,
  WorktreeRemoval,
  WorktreeRemovalOutcome,
  WorktreeRemovalRequest
} from "@ging/core/extension/worktreeRemoval";
import type { HostLogger, L10n } from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import type { WorktreeCleanupCandidate } from "@ging/shared/types";

import type { Tab } from "./tabs";
import {
  isRefusal,
  isRepoTab,
  type RepoTab,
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
  removal: Pick<WorktreeRemoval, "remove" | "removeMany">;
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

  /**
   * Remove each of `rows` in turn — linked worktrees of the repository Tab
   * `id` is on, the user having asked for them all at once, each with
   * whether what it would lose goes too — asking nothing and saying
   * nothing. `list` reads git's listing of the repository's worktrees, as
   * `remove`'s `listed`: read once to start, and again before each row,
   * which is skipped when the rule the view greys Remove out by refuses it
   * by then (`cannotRemove`), or its detached HEAD is not the one the user
   * was shown (`headMoved`), with why. Resolves to what came of each row,
   * in order (core's `removeMany`); "busy" while another removal runs; null
   * when there is no such Tab, or `list` cannot be read to start.
   */
  removeMany(
    id: number,
    rows: readonly WorktreeBatchRow[],
    list: () => Promise<readonly WorktreeEntry[]>,
    options: {
      signal: AbortSignal;
      onProgress?: (index: number, state: WorktreeBatchOutcome | { kind: "running" }) => void;
    }
  ): Promise<WorktreeBatchOutcome[] | "busy" | null>;
};

/** One row of a batch: a worktree as git lists it, and whether what it
 *  would lose goes too (`WorktreeBatchItem`). */
export type WorktreeBatchRow = Pick<
  WorktreeBatchItem,
  "worktree" | "force" | "loseAutostash" | "loseSubmodules"
> & {
  /** What it had checked out as the user was shown it: what they said yes to
   *  removing (#780). */
  shown: Pick<WorktreeCleanupCandidate, "branch" | "head">;
};

/** Whether `now` has another commit checked out than `shown`, detached then
 *  or now: a commit made on a detached HEAD is on no branch, and removing the
 *  worktree leaves no ref to it. On a branch both times, the branch has it. */
const headMoved = (shown: WorktreeBatchRow["shown"], now: WorktreeEntry) =>
  (shown.branch === null || now.branch === null) && now.head !== shown.head;

/** A Tab closed to let go of a worktree, as it was: to open it again. */
type ClosedTab = { worktree: string; repository: string; standalone: boolean };

/** Why a worktree was not let go of: what is said of it, and whether the
 *  single removal says it — not of a Tab waiting for an answer, nor of one
 *  the user kept, which said so itself. */
type Kept = { why: string; say: boolean };

export function createWorktreeRemover<V, P extends TabPageLike, W extends TabPageLike = P>(
  deps: WorktreeRemoverDeps<V, P, W>
): WorktreeRemover {
  type RepoTabOf = RepoTab<V, P>;

  /** The repository's Tab `id` of the window's, and its repositories' Tabs
   *  (a new tab shows no worktree, #501); null when there is none. */
  const repoTabOf = (id: number) => {
    const window = deps.window();
    if (window === null) return null;
    const repoTabs = () => window.tabs.list().filter(isRepoTab);
    const tab = repoTabs().find((t) => t.id === id);
    if (tab === undefined || tab.content.standalone) return null;
    return { window, tab, repoTabs };
  };

  /** What removing `path` from `tab` knows of the window: the Tabs on the
   *  worktree, which lets go of it, and the rule it is refused by. */
  const worktreeIn = (
    window: TabWindow<V, P, W>,
    tab: RepoTabOf,
    repoTabs: () => RepoTabOf[],
    path: string
  ) => {
    // As the Tabs spell it: a working tree is in one Tab at a time.
    const worktree = window.resolve(path);
    /** The Tabs on the worktree, or on a folder in it — a repository
     *  nested there (#619): what lets go of it before git runs. */
    const onWorktree = () =>
      repoTabs().filter((t) => repoContainingPath(t.content.worktree, [worktree]) !== null);
    /** The Tab that asked shows the worktree, or a worktree nested in its
     *  folder: it goes back to the main worktree before git runs. */
    const current = () => repoContainingPath(tab.content.worktree, [worktree]) !== null;
    /** Why the worktree listed `at` in `listed` cannot be removed now, by
     *  the rule the Worktrees view greys Remove out by (#620): the Tab that
     *  asked showing it as listed now — none once it has gone back to the
     *  main worktree — and a Tab other than `except` waiting for an answer. */
    const refusal = (listed: readonly WorktreeEntry[], at: number, except: RepoTabOf | null) =>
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
    /** Nothing removed, for `why`: logged, and said but for a Tab waiting
     *  for an answer, a question over which is not asked. */
    const refused = (why: CannotRemove): Kept => {
      deps.logger.log(`worktree.remove: ${worktree} kept: ${why}`);
      return { why: cannotRemoveMessage(deps.l10n, why), say: why !== "asking" };
    };
    return { worktree, onWorktree, current, refusal, refused };
  };

  /**
   * Let go of `at` of `listed` in `tab`: `tab` goes back to `main` first
   * when `switchBack`; each other Tab on it closed, put in `closed` to be
   * opened again (`openAgain`). Null once it is let go of; else why not,
   * nothing let go of.
   */
  const letGo = async (
    window: TabWindow<V, P, W>,
    tab: RepoTabOf,
    on: ReturnType<typeof worktreeIn>,
    how: {
      listed: readonly WorktreeEntry[];
      at: number;
      /** Whether the user said yes to letting go of the Tab `t` on it. */
      agreed: (t: RepoTabOf) => boolean;
      /** The Tab whose own question is the one being answered — the single
       *  removal's — left out of the Tabs that may not wait for an answer;
       *  null for none, a batch asking nothing. */
      asker: RepoTabOf | null;
      switchBack: boolean;
      closed: ClosedTab[];
      openAgain: () => void;
    }
  ): Promise<Kept | null> => {
    const { worktree, onWorktree } = on;
    const { listed, at, closed, openAgain } = how;
    const main = listed[0].path;
    /** Why the worktree cannot be let go of as asked: a Tab on it the user
     *  did not agree to — opened since — or the rule refuses it by now
     *  (`refusal`). */
    const refused = (): Kept | null => {
      const unsaid = onWorktree().find((t) => !how.agreed(t));
      if (unsaid !== undefined) {
        deps.logger.log(
          `worktree.remove: ${unsaid.content.worktree} was opened in a Tab meanwhile, ${worktree} kept`
        );
        return {
          why: deps.l10n.t("desktop.worktree.cannotRemove.openedMeanwhile", worktree),
          say: true
        };
      }
      const why = on.refusal(listed, at, how.asker);
      return why === null ? null : on.refused(why);
    };
    const keptBy = (line: string): Kept => {
      deps.logger.log(line);
      return { why: deps.l10n.t("desktop.worktree.cannotRemove.kept"), say: false };
    };
    // In turn with the opens and switches asked before (#619): one on the
    // main worktree, or on this one, is in the Tabs by then — once git has
    // told it a worktree to show (#610).
    await window.settled();
    const first = refused();
    if (first !== null) return first;
    if (how.switchBack) {
      const switched = await window.switchWorktree(tab.id, window.resolve(main));
      if (switched === "elsewhere") return on.refused("mainElsewhere");
      // The main worktree no working tree of the repository to show now:
      // said by why, as the Worktrees view says it (#610).
      if (isRefusal(switched)) {
        deps.logger.log(
          `worktree.remove: cannot go back to ${main}: ${switched.unusable}, ${worktree} kept`
        );
        return { why: refusedMessage(deps.l10n, main, switched, "switch"), say: true };
      }
      if (switched !== "switched") {
        return keptBy(`worktree.remove: the Tab on ${worktree} stayed there, nothing removed`);
      }
    }
    const second = refused();
    if (second !== null) return second;
    for (const other of onWorktree().filter((t) => t !== tab)) {
      // Closed meanwhile: nothing to let go of.
      if (!window.tabs.list().includes(other)) continue;
      // Opened on it, or waiting for an answer, since the user was asked
      // about closing another: closing it would drop the question.
      const meanwhile = refused();
      if (meanwhile !== null) {
        openAgain();
        return meanwhile;
      }
      const was = {
        worktree: other.content.worktree,
        repository: other.content.repository,
        standalone: other.content.standalone
      };
      // eslint-disable-next-line no-await-in-loop -- one at a time: each may ask the user
      if (await window.close(other.id)) closed.push(was);
      else if (window.tabs.list().includes(other)) {
        openAgain();
        return keptBy(`worktree.remove: the Tab on ${was.worktree} stayed open, ${worktree} kept`);
      }
    }
    // Opened on it while the user was asked about closing one.
    const last = refused();
    if (last !== null) openAgain();
    return last;
  };

  /** Open the Tabs in `closed` again, behind the others, in their order;
   *  `onOpened` told of each Tab the opening made — not of one it found on
   *  the worktree already, which someone else opened meanwhile (#758). */
  const openAgainIn = (
    window: TabWindow<V, P, W>,
    closed: ClosedTab[],
    onOpened: (tab: RepoTabOf) => void = () => {}
  ) => {
    const again = closed.splice(0);
    if (window.tabs.disposed()) return;
    for (const was of again) {
      /** The Tabs as the open starts: taken in turn just before it, when
       *  every open asked before has settled and this one has not begun. */
      let before: ReadonlySet<unknown> | null = null;
      void window.settled().then(() => {
        before = new Set(window.tabs.list());
      });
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
          } else if (before !== null && !before.has(opened)) onOpened(opened);
        },
        (e: unknown) =>
          deps.logger.logError(
            `worktree.remove: opening ${was.worktree} again failed: ${String(e)}`
          )
      );
    }
  };

  return {
    async remove(id, path, listed, signal) {
      const found = repoTabOf(id);
      if (found === null) return null;
      const { window, tab, repoTabs } = found;
      const at = listed.findIndex((entry) => entry.path === path);
      if (at === -1) {
        deps.logger.log(`worktree.remove: ${path} is not among the worktrees listed, kept`);
        return null;
      }
      const on = worktreeIn(window, tab, repoTabs, path);
      const current = on.current();
      /** The Tabs the question says let go of it: the ones on it now. */
      const said = on.onWorktree();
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
      const refusedFirst = on.refusal(listed, at, null);
      if (refusedFirst !== null) {
        const kept = on.refused(refusedFirst);
        if (kept.say) void prompts.showError(kept.why);
        return null;
      }
      /** The Tabs closed to let go of the worktree, as they were. */
      const closed: ClosedTab[] = [];
      const openAgain = () => openAgainIn(window, closed);
      return deps.removal.remove({
        repo: listed[0].path,
        worktree: path,
        prompts,
        leaving: { switchBack: current, closeTab: said.some((t) => t !== tab) },
        signal,
        release: async () => {
          const kept = await letGo(window, tab, on, {
            listed,
            at,
            agreed: (t) => said.includes(t),
            asker: tab,
            switchBack: current,
            closed,
            openAgain
          });
          if (kept === null) return true;
          if (kept.say) void prompts.showError(kept.why);
          return false;
        },
        reopen: openAgain,
        reveal: deps.reveal,
        refresh: () => {
          if (window.tabs.list().includes(tab)) deps.refresh(tab);
        }
      });
    },

    async removeMany(id, rows, list, options) {
      const found = repoTabOf(id);
      if (found === null) return null;
      const { window, tab, repoTabs } = found;
      let listed: readonly WorktreeEntry[];
      try {
        listed = await list();
      } catch (e: unknown) {
        deps.logger.log(`worktree.remove: cannot list the worktrees: ${String(e)}`);
        return null;
      }
      if (listed.length === 0) return null;
      const main = listed[0].path;
      /** The Tabs the batch closed for a row and made again, each with the
       *  worktree it was made on: ones the user said yes to letting go of,
       *  as they were before — not one the open found there already (#758). */
      const reopened = new Map<RepoTabOf, string>();
      const items = rows.map((row): WorktreeBatchItem => {
        const on = worktreeIn(window, tab, repoTabs, row.worktree);
        /** The Tabs the user said yes to letting go of it: the ones on it
         *  as the batch starts. */
        const said = on.onWorktree();
        const closed: ClosedTab[] = [];
        const openAgain = () =>
          openAgainIn(window, closed, (again) => reopened.set(again, again.content.worktree));
        /** Skipped, for `why`. */
        const skip = (why: string) => {
          deps.logger.log(`worktree.remove: ${row.worktree} skipped: ${why}`);
          return why;
        };
        /** Git's listing as it is now — locked, say, since it was asked —
         *  and where the row is in it, -1 when it is not; or why the row is
         *  skipped. */
        const look = async (): Promise<{ now: readonly WorktreeEntry[]; at: number } | string> => {
          let now: readonly WorktreeEntry[];
          try {
            now = await list();
          } catch (e: unknown) {
            return deps.l10n.t("worktree.remove.failed", row.worktree) + ": " + String(e);
          }
          const at = now.findIndex((entry) => entry.path === row.worktree);
          if (at !== -1 && headMoved(row.shown, now[at])) {
            return deps.l10n.t("desktop.worktree.cannotRemove.headMoved");
          }
          return { now, at };
        };
        return {
          repo: main,
          worktree: row.worktree,
          force: row.force,
          loseAutostash: row.loseAutostash,
          loseSubmodules: row.loseSubmodules,
          release: async () => {
            const before = await look();
            if (typeof before === "string") return skip(before);
            if (before.at === -1) return skip(deps.l10n.t("worktree.remove.failed", row.worktree));
            // The Tab that asked shows it now — none it showed before, once
            // it went back to the main worktree for another row.
            const switchBack = window.tabs.list().includes(tab) && on.current();
            const kept = await letGo(window, tab, on, {
              listed: before.now,
              at: before.at,
              // A Tab it opened again only while it shows what it was
              // opened again on: moved since, someone else moved it.
              agreed: (t) => said.includes(t) || reopened.get(t) === t.content.worktree,
              // The Tab that asked too: nothing is asked of a row, so a
              // question it waits on is one the batch would drop.
              asker: null,
              switchBack,
              closed,
              openAgain
            });
            if (kept !== null) return kept.why;
            // Again: a Tab it closed may have waited for the user, who may
            // have committed there meanwhile (#780). One they removed goes
            // on: core reads off the repository that it is gone (ADR-0030).
            const after = await look();
            if (typeof after !== "string") return null;
            openAgain();
            return skip(after);
          },
          reopen: openAgain,
          refresh: () => {
            if (window.tabs.list().includes(tab)) deps.refresh(tab);
          }
        };
      });
      return deps.removal.removeMany(items, options);
    }
  };
}
