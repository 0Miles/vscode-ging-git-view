/* How the desktop host opens a repository the user points at (#394): Open
 * Folder and Initialize Repository, from the Welcome page or the menu, and a
 * repository of the recently opened list. Open Folder takes several folders
 * at once, and a folder in no repository whose subfolders are repositories
 * offers to open those. The folder is asked of the system's
 * own dialog, through `NativeDialogs` (ADR-0032); what opens it in a Tab, what
 * checks a folder and what makes a repository are handed in, so vitest drives
 * all of it with fakes. */

import { basename } from "node:path";

import type { HostLogger, L10n } from "@ging/core/host/ports";
import { type NativeDialogs, pickOne } from "@ging/desktop/ports/prompts";

import type { RepoToOpen, Unusable } from "./repoToOpen";

/** What Initialize Repository answers: the repository, and whether it made it. */
type Initialized = { repo: string; created: boolean };

/** An open asked for before its repository is known (`TabWindow.ask`). */
export type AskedRepoOpen = {
  /** Open `repo`, a repository as git spells it, in a Tab of its own, or
   *  focus the Tab it is open in; it goes first in the recent list. */
  open(repo: string): void;
  /** Nothing is opened after all. */
  drop(): void;
};

export type RepoOpeningDeps = {
  dialogs: Pick<NativeDialogs, "showOpenDialog" | "showMessageBox">;
  l10n: L10n;
  logger: Pick<HostLogger, "log">;
  /** The repository `folder` names, or that it names none (`repoToOpen`). */
  check(folder: string): Promise<RepoToOpen>;
  /** The repositories right inside `folder`, one level down, in the order
   *  to open them (`reposInSubfolders`). */
  subRepos(folder: string): Promise<string[]>;
  /** Open `repo` in a Tab of its own behind the one in front — or leave the
   *  Tab it is open in where it is — once every open asked before has
   *  settled: the second and later of several opened at once. It goes on the
   *  recent list too. */
  openBehind(repo: string): void;
  /** Core's Initialize Repository: a repository in `folder`, or `undefined`
   *  once it has said why there is none. */
  initRepo(folder: string): Promise<Initialized | undefined>;
  /** Ask for an open where it is asked from, as each command starts —
   *  before its dialog and its check — so what it is asked from is not
   *  handed out meanwhile (#502). */
  ask(): AskedRepoOpen;
  /** `repo` as an open Tab or the known set spells it, if it is one of
   *  theirs under another spelling; otherwise as given (`TabWindow.resolve`,
   *  the spelling `openRepo` opens it under). */
  resolve(repo: string): string;
};

export type RepoOpening = {
  /** Ask for folders — one or several — and open the repository each is in,
   *  the first in front and the rest behind it. A folder in none whose
   *  subfolders are repositories offers to open those; one whose are not is
   *  offered Initialize Repository instead. */
  openFolder(): Promise<void>;
  /** Ask for a folder — the dialog can make one — and open the repository
   *  made there; a folder that already is one is opened as it is. False when
   *  no folder was chosen: what the menu's Init puts back (#588). */
  initRepo(): Promise<boolean>;
  /** Open `repo`, a repository of the recent list, if it still is one;
   *  otherwise say so. It stays on the list either way (GLOSSARY.md's
   *  Current repository: nothing tells a deleted folder from an unmounted
   *  one). */
  openRecent(repo: string): Promise<void>;
};

/** The folder the user chose, its dialog's button saying `button`, or `null`
 *  when they chose none. */
export function pickFolder(
  dialogs: Pick<NativeDialogs, "showOpenDialog">,
  button: string
): Promise<string | null> {
  return pickOne(dialogs, {
    // `createDirectory` is macOS's: Windows' and Linux's dialogs can make a
    // folder as they are.
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: button
  });
}

/** The folders the user chose — several at once if they like — their
 *  dialog's button saying `button`; none when they cancelled. */
export async function pickFolders(
  dialogs: Pick<NativeDialogs, "showOpenDialog">,
  button: string
): Promise<string[]> {
  const { canceled, filePaths } = await dialogs.showOpenDialog({
    properties: ["openDirectory", "createDirectory", "multiSelections"],
    buttonLabel: button
  });
  return canceled ? [] : filePaths;
}

/** How many subfolders' names the question about opening them lists before
 *  it says only how many more there are. */
const SUB_REPOS_LISTED = 15;

export function createRepoOpening(deps: RepoOpeningDeps): RepoOpening {
  const { dialogs, l10n, logger } = deps;

  /** The repository Initialize Repository made in `folder`, or found there;
   *  undefined once init has said why there is none. */
  const init = async (folder: string): Promise<string | undefined> => {
    const made = await deps.initRepo(folder);
    if (made === undefined) return undefined;
    logger.log(
      made.created
        ? `init: made a repository in ${made.repo}`
        : `init: ${made.repo} already is a repository, opening it`
    );
    return made.repo;
  };

  /** Open `repos`, each once, in their order: the first as `asked` opens it,
   *  the rest behind it. */
  const openAll = (repos: readonly string[], asked: AskedRepoOpen) => {
    const [first, ...rest] = [...new Set(repos)];
    if (first === undefined) return;
    asked.open(first);
    for (const repo of rest) deps.openBehind(repo);
  };

  /** `run` with an open asked for, dropped unless `run` opened it. */
  const asking = async <T>(run: (asked: AskedRepoOpen) => Promise<T>): Promise<T> => {
    const asked = deps.ask();
    try {
      return await run(asked);
    } finally {
      asked.drop();
    }
  };

  /** Say why `path` opens nothing, in a box over the window. */
  const cannotOpen = (path: string, why: Unusable) =>
    dialogs.showMessageBox({
      type: "error",
      message: l10n.t("error.unableToLoadGitGraph"),
      detail: l10n.t(CANNOT_OPEN[why], path)
    });

  /** Offer to open `repos`, the repositories in `folder`'s subfolders:
   *  whether the user said to. */
  const offerSubRepos = async (folder: string, repos: readonly string[]): Promise<boolean> => {
    const names = repos.slice(0, SUB_REPOS_LISTED).map((repo) => `• ${basename(repo)}`);
    if (repos.length > SUB_REPOS_LISTED) {
      names.push(l10n.t("desktop.openSubRepos.more", String(repos.length - SUB_REPOS_LISTED)));
    }
    const { response } = await dialogs.showMessageBox({
      type: "question",
      message: l10n.t("desktop.openSubRepos.message", folder, String(repos.length)),
      detail: names.join("\n"),
      buttons: [l10n.t("desktop.openSubRepos.open"), l10n.t("dialog.cancel")],
      defaultId: 0,
      cancelId: 1
    });
    return response === 0;
  };

  /** The repositories Open Folder opens for `folder`, once the user has been
   *  asked whatever it takes: the one it is in; or, in none, those in its
   *  subfolders, or one made there; or none, said why. */
  const reposFor = async (folder: string): Promise<string[]> => {
    const target = await deps.check(folder);
    if ("repo" in target) {
      logger.log(`open folder: opening ${target.repo}`);
      return [target.repo];
    }
    logger.log(`open folder: cannot open ${folder} (${target.why})`);
    // Only a folder in no repository is one to make a repository in, or to
    // look for repositories under: a bare one, or a .git folder, has no
    // working tree to give it.
    if (target.why !== "notRepository") {
      await cannotOpen(folder, target.why);
      return [];
    }
    const subRepos = await deps.subRepos(folder);
    if (subRepos.length > 0) {
      logger.log(`open folder: ${subRepos.length} repositories in ${folder}'s subfolders`);
      if (!(await offerSubRepos(folder, subRepos))) return [];
      logger.log(`open folder: opening the repositories in ${folder}'s subfolders`);
      return subRepos;
    }
    const { response } = await dialogs.showMessageBox({
      type: "warning",
      message: l10n.t("desktop.cannotOpenRepo", folder),
      buttons: [l10n.t("desktop.initThisFolder"), l10n.t("dialog.cancel")],
      defaultId: 0,
      cancelId: 1
    });
    if (response !== 0) return [];
    const made = await init(folder);
    return made === undefined ? [] : [made];
  };

  return {
    openFolder: () =>
      asking(async (asked) => {
        const folders = await pickFolders(dialogs, l10n.t("desktop.folderDialog.open"));
        const repos: string[] = [];
        // One folder at a time: each may ask something of its own.
        for (const folder of folders) repos.push(...(await reposFor(folder))); // eslint-disable-line no-await-in-loop -- one question at a time
        openAll(repos, asked);
      }),

    initRepo: () =>
      asking(async (asked) => {
        const folder = await pickFolder(dialogs, l10n.t("desktop.folderDialog.initialize"));
        if (folder === null) return false;
        const made = await init(folder);
        if (made !== undefined) asked.open(made);
        return true;
      }),

    openRecent: (repo) =>
      asking(async (asked) => {
        const target = await deps.check(repo);
        if ("repo" in target) {
          // The repository itself, however git spells it today (a symlink, a
          // short name, a drive letter's case: `resolve`), not one around its
          // folder: a folder whose own repository has gone may now be inside
          // another, which is not the one the list names.
          if (deps.resolve(target.repo) === repo) {
            logger.log(`recent: opening ${repo}`);
            asked.open(repo);
            return;
          }
          logger.log(`recent: cannot open ${repo}, it is inside ${target.repo} now`);
          await cannotOpen(repo, "notRepository");
          return;
        }
        logger.log(`recent: cannot open ${repo} (${target.why})`);
        await cannotOpen(repo, target.why);
      })
  };
}

/** What each `Unusable` says, of the path. */
const CANNOT_OPEN: Record<Unusable, string> = {
  missing: "desktop.folderNotFound",
  notRepository: "desktop.cannotOpenRepo",
  noWorkTree: "desktop.noWorkTree"
};
