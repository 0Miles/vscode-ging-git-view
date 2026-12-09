/* Clone Repository on the desktop host (#395), from the Welcome page or the
 * menu: the URL asked in the Welcome page's host prompt overlay, the folder
 * to put it in asked of the system's own dialog (`NativeDialogs`, ADR-0032),
 * then core's clone, its progress shown on the Welcome page with a way to
 * cancel it, and the repository opened in a Tab. A credential git needs is
 * asked on the Welcome page too, through an askpass route of the clone's own.
 * A URL with a password or token in it is asked about first (#471): git would
 * save it, as it is, in the new repository's `.git/config`.
 * Everything it reaches out to is handed in, so vitest drives all of it with
 * fakes. */

import type { CloneProgress } from "@ging/core/backend/actions/clone";
import type { RepoCloneCommand } from "@ging/core/extension/repoCloneCommand";
import type { HostLogger, L10n, Prompts } from "@ging/core/host/ports";
import type { NativeDialogs } from "@ging/desktop/ports/prompts";
import type { ClonePanel } from "@ging/webview/desktop/welcome/protocol";

import { pickFolder } from "./repoOpening";

/** How often at most a clone's progress is shown anew: git writes a line for
 *  every object, and each one shown is a message to the window's page. */
export const PROGRESS_INTERVAL_MS = 100;

export type RepoCloningDeps = {
  /** The Welcome page's: the URL is asked there, and what to do with the
   *  credentials in it. */
  prompts: Pick<Prompts, "input" | "choose" | "showWarning">;
  dialogs: Pick<NativeDialogs, "showOpenDialog">;
  /** The system's message box over no window: what is said once the window
   *  the clone was asked in has gone (#528). */
  windowlessDialogs: Pick<NativeDialogs, "showMessageBox">;
  l10n: L10n;
  logger: Pick<HostLogger, "log">;
  /** Core's Clone Repository. */
  command: Pick<
    RepoCloneCommand,
    "urlProblem" | "folderFor" | "shownUrl" | "hasCredentials" | "removeCredentials" | "cloneRepo"
  >;
  /** An environment for one clone's git whose credential prompts are asked
   *  on the Welcome page (an askpass route), and how to let it go. */
  askpassRoute(): { env: NodeJS.ProcessEnv; dispose(): void };
  /** Open `repo`, a repository as git spells it, in a Tab of its own; it goes
   *  first in the recent list. */
  openRepo(repo: string): void;
  /** What `panel` or `cloning` answer has changed. */
  onChange(): void;
  now?: () => number;
};

export type RepoCloning = {
  /** Ask for a URL and a folder, and clone; then open the repository. Does
   *  nothing while a clone is asked for or running: one at a time. True once
   *  a clone ran — cloned, failed or cancelled — and false when none did: the
   *  user cancelled a question before it (what the menu's Clone puts back,
   *  #588), or one was asked for or running already. */
  clone(): Promise<boolean>;
  /** Cancel the clone running: git is sent a kill, and what it made removed. */
  cancel(): void;
  /** A clone is being asked for or running, or the one that ended has not
   *  yet been handed to `openRepo` (its credentials being taken out). */
  busy(): boolean;
  /** The clone running — git still at it, so that cancelling it removes
   *  what it made — by its URL, without any credentials in it, and the
   *  folder it goes in; `null` with none, or once it has ended (#589). */
  cloneRunning(): { url: string; folder: string } | null;
  /** What the Welcome page shows of the clone running, or of the one that
   *  ended until it is handed to `openRepo` (#589); `null` with none. */
  panel(): ClonePanel | null;
  /** The window is going: the clone running is cancelled, and opens nothing.
   *  Resolves once it has ended and what it made is removed. */
  dispose(): Promise<void>;
};

/** What to clone and where, and whether to take the credentials out of the
 *  clone's remote URL once it is made. */
type Target = { url: string; folder: string; removeCredentials: boolean };

/** The clone running: where to, how far, and how to stop it. */
type Running = {
  url: string;
  folder: string;
  progress: CloneProgress | null;
  abort: AbortController;
};

export function createRepoCloning(deps: RepoCloningDeps): RepoCloning {
  const { prompts, dialogs, l10n, logger, command } = deps;
  const now = deps.now ?? Date.now;
  /** Asking for the URL or the folder: no second clone meanwhile. */
  let asking = false;
  let running: Running | null = null;
  /** The clone that has made its repository, while what follows it is under
   *  way: taking the credentials out, until the repository is handed to
   *  `openRepo`. Its new tab is not empty meanwhile (#501): what took its
   *  place would dispose of it, and the cloned repository would never open.
   *  Its Welcome page shows it busy (#589): a Clone there would do nothing. */
  let finishing: { url: string; folder: string } | null = null;
  /** Settles once the clone running has ended, removed what it made included. */
  let ended: Promise<void> = Promise.resolve();
  let disposed = false;
  /** When the progress was last shown. */
  let shownAt = -Infinity;

  /** The folder the clone goes in, as the user chose it, or `null`. */
  const pickParent = () => pickFolder(dialogs, l10n.t("desktop.folderDialog.clone"));

  /** For a URL with credentials in it, whether to take them out of the
   *  clone's remote URL: `null` when the user cancelled. No credentials in
   *  the question: it says what git does with them, not what they are. */
  const askAboutCredentials = async (): Promise<boolean | null> => {
    const answer = await prompts.choose(l10n.t("desktop.clone.credentials.message"), {
      detail: l10n.t("desktop.clone.credentials.detail"),
      actions: [
        { label: l10n.t("desktop.clone.credentials.remove"), value: true },
        { label: l10n.t("desktop.clone.credentials.keep"), value: false }
      ]
    });
    return answer ?? null;
  };

  /** Ask what to clone and where: the URL, trimmed, what to do with any
   *  credentials in it, and the folder for it. */
  const ask = async (): Promise<Target | null> => {
    const answer = await prompts.input({
      prompt: l10n.t("desktop.clone.urlPrompt"),
      placeholder: l10n.t("desktop.clone.urlPlaceholder"),
      validate: (text) => command.urlProblem(text)
    });
    if (answer === undefined || disposed) return null;
    const url = answer.trim();
    const removeCredentials = command.hasCredentials(url) ? await askAboutCredentials() : false;
    if (removeCredentials === null) logger.log("clone: cancelled");
    if (removeCredentials === null || disposed) return null;
    const parent = await pickParent();
    if (parent === null || disposed) return null;
    return { url, folder: command.folderFor(parent, url), removeCredentials };
  };

  /** Take the credentials out of `repo`'s remote URL, cloned from `url`; when
   *  that fails, say they are still there. Neither says what they are. Said
   *  over the window, or, once it has gone, in a box of its own, waited for:
   *  the app quitting waits for the clone's end (#528). */
  const stripRemoteCredentials = async (repo: string, url: string): Promise<void> => {
    const removed = await command.removeCredentials(repo, url);
    logger.log(
      `clone: ${removed ? "removed" : "could not remove"} the credentials from the remote URL of ${repo}`
    );
    if (removed) return;
    const message = l10n.t("desktop.clone.credentials.notRemoved", repo);
    if (!disposed) {
      prompts.showWarning(message);
      return;
    }
    await deps.windowlessDialogs
      .showMessageBox({ type: "warning", message })
      .catch((e: unknown) =>
        logger.log(`clone: could not say the credentials are still in ${repo}: ${String(e)}`)
      );
  };

  const run = async ({ url, folder, removeCredentials }: Target): Promise<void> => {
    const abort = new AbortController();
    const clone: Running = { url, folder, progress: null, abort };
    // Running before it is no longer asked for: never idle between (#527).
    running = clone;
    asking = false;
    deps.onChange();
    const route = deps.askpassRoute();
    logger.log(`clone: ${command.shownUrl(url)} into ${folder}`);
    let cloned: { repo: string } | undefined;
    try {
      cloned = await command.cloneRepo(url, folder, {
        signal: abort.signal,
        gitEnv: route.env,
        onProgress: (progress) => {
          clone.progress = progress;
          // Every so often, and always at a stage's end.
          if (now() - shownAt < PROGRESS_INTERVAL_MS && progress.percent < 100) return;
          shownAt = now();
          deps.onChange();
        }
      });
    } finally {
      route.dispose();
      // Finishing only once a repository is made: a clone that failed — or
      // whose core's clone rejected, as it is not meant to — is idle again
      // at once, never busy for good (#589).
      if (cloned !== undefined) finishing = { url, folder };
      running = null;
      deps.onChange();
    }
    if (cloned === undefined) {
      logger.log(abort.signal.aborted ? "clone: cancelled" : "clone: did not clone");
      return;
    }
    /** Handed to `openRepo`, whose page takes the panel's place. */
    let handedOver = false;
    try {
      // Taken out even from a clone the window is gone before opening: it is
      // on the disk all the same.
      if (removeCredentials) await stripRemoteCredentials(cloned.repo, url);
      // Idle again as the repository is handed over: its own new tab is the
      // one that becomes its Tab, and `openRepo` asks that the new tab be
      // idle (tabWindow.ts). Its request is in line before any made after.
      finishing = null;
      if (disposed) logger.log(abort.signal.aborted ? "clone: cancelled" : "clone: did not clone");
      else {
        logger.log(`clone: cloned ${cloned.repo}`);
        handedOver = true;
        deps.openRepo(cloned.repo);
      }
    } finally {
      finishing = null;
      // Not handed over — taking the credentials out threw — the panel goes.
      if (!handedOver && !disposed) deps.onChange();
    }
  };

  return {
    clone: async () => {
      if (asking || running !== null || finishing !== null || disposed) {
        logger.log("clone: one is already being asked for or running");
        return false;
      }
      asking = true;
      deps.onChange();
      /** Asked for no longer, and nothing to run. */
      const dropped = () => {
        asking = false;
        deps.onChange();
      };
      let target: Target | null;
      try {
        target = await ask();
      } catch (e: unknown) {
        dropped();
        throw e;
      }
      if (target === null) {
        dropped();
        return false;
      }
      // Asked for until it runs (`run`): a launch waiting for it, or what
      // takes the place of an idle new tab, would come in between (#527).
      ended = run(target);
      await ended;
      return true;
    },

    cancel: () => {
      if (running === null || running.abort.signal.aborted) return;
      logger.log("clone: cancelling");
      running.abort.abort();
      deps.onChange();
    },

    busy: () => asking || running !== null || finishing !== null,

    cloneRunning: () =>
      running === null ? null : { url: command.shownUrl(running.url), folder: running.folder },

    panel: () => {
      const shown = running ?? finishing;
      if (shown === null) return null;
      const header = {
        title: l10n.t("desktop.clone.title", command.shownUrl(shown.url)),
        folder: l10n.t("desktop.clone.into", shown.folder),
        cancel: l10n.t("dialog.cancel")
      };
      // Made, and being finished: too late to cancel (#589).
      if (running === null) {
        return {
          ...header,
          stage: l10n.t("desktop.clone.finishing"),
          percent: null,
          cancelling: true
        };
      }
      const cancelling = running.abort.signal.aborted;
      return {
        ...header,
        stage: cancelling
          ? l10n.t("desktop.clone.cancelling")
          : (running.progress?.text ?? l10n.t("desktop.clone.starting")),
        percent: cancelling ? null : (running.progress?.percent ?? null),
        cancelling
      };
    },

    dispose: () => {
      disposed = true;
      running?.abort.abort();
      // A clone that failed has said so already: only its end is waited for.
      return ended.catch(() => {});
    }
  };
}
