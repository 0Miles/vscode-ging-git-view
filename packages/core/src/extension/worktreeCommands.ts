/**
 * Adding a worktree to a repository (#509), asked through the host's
 * `Prompts` as the remote commands are: which branch — one of its local
 * branches no worktree has checked out, a new one from a start point, or a
 * local one made from a remote branch — then where, then `git worktree add`
 * inside the host's `runRepoMutation`. Whether it went through is read off the
 * repository afterwards (ADR-0030): whether the new folder is among its
 * worktrees, and, for a new branch, whether the branch was made. The desktop
 * host switches its Tab to the worktree it answers. From a commit (#513, the
 * graph's commit menu), the branch is a new one, its start point that commit
 * unless changed.
 *
 * Locking, unlocking and pruning worktrees (#511) go the same way: Lock asks
 * for a one-line reason, Unlock asks nothing, and Prune — which `git worktree
 * prune` cannot narrow to some of them — lists every worktree it will clear
 * and what clearing means, only to tell. The main worktree is neither locked
 * nor unlocked. Each is judged by the worktrees listed afterwards (ADR-0030);
 * when they cannot be listed, by what git itself answered, and when that read
 * is stopped by its abort signal (#450), it is logged and nothing is said.
 * One worktree command runs at a time: another asked meanwhile does nothing.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { worktreeHolding } from "@ging/core/backend/actions/branch";
import { listWorktrees } from "@ging/core/backend/queries/listWorktrees";
import { gitFolderPlace } from "@ging/core/backend/utils/git";
import { formatGitError, isGitAborted } from "@ging/core/backend/utils/gitError";
import type { CommandKitDeps, MutationDeps } from "@ging/core/extension/commandKit";
import type { PickItem, Prompts } from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import { REMOTE_PREFIX } from "@ging/shared/backend/utils/branchRef";
import { isRefNameInvalid } from "@ging/shared/backend/utils/refName";
import { worktreeRefusedOn } from "@ging/shared/backend/utils/worktreeBranch";

export type WorktreeCommandsDeps = Pick<CommandKitDeps, "l10n" | "gitClientFor" | "logger"> &
  MutationDeps & {
    prompts: Pick<Prompts, "pick" | "input" | "showError" | "choose">;
    /** The git clients an add runs on (`add`, `addAtCommit`) when not
     *  `gitClientFor`'s: ones stopped once whoever asked is gone (#615). Lock,
     *  unlock and prune run on `gitClientFor`'s all the same, so what the
     *  user confirmed is done to the end. */
    addGitClientFor?: CommandKitDeps["gitClientFor"];
  };

export type WorktreeCommands = ReturnType<typeof createWorktreeCommands>;

/** The branch a worktree is asked to be added on (#509, #616): a local
 *  branch, checked out as it is, or a remote one — `<remote>/<name>`, as git
 *  names its tracking ref — from which a local branch is made, its name
 *  asked. Told apart by kind, never by a `remotes/` prefix, which a local
 *  branch's name may begin with too. */
export type Checkout = { local: string } | { remote: string };

/** What `git worktree add` is run for: a local branch as it is, or a new
 *  branch made at `startPoint` (`-b`). */
type Plan = { branch: string } | { newBranch: string; startPoint: string };

/** The branches a worktree could be added on, as git has them now. */
type Branches = {
  /** Local branch names. */
  local: string[];
  /** Remote branches, in the branch-list format (`remotes/origin/x`). */
  remote: string[];
  /** Local branch → the path of the other worktree that has it checked out
   *  (never `head`). */
  checkedOutElsewhere: Record<string, string>;
  /** The branch checked out here, or null when detached. */
  head: string | null;
  worktrees: WorktreeEntry[];
};

/** The {@link Checkout} a branch the page names is (#616): the name as the
 *  Branches view lists it, `remotes/<remote>/<name>` for a remote branch.
 *  Read against the local branches git has — `local` — not off the prefix: a
 *  local branch listed under that name is the local one, whatever its name
 *  begins with. One listed nowhere is taken as local, for git to refuse. */
export function checkoutNamed(local: readonly string[], name: string): Checkout {
  if (!local.includes(name) && name.startsWith(REMOTE_PREFIX)) {
    return { remote: name.slice(REMOTE_PREFIX.length) };
  }
  return { local: name };
}

/** The characters a folder name cannot hold on Windows, `/` and control
 *  characters too: each becomes `-` in the folder offered. */
// eslint-disable-next-line no-control-regex -- the control characters are what it is for
const NOT_IN_FOLDER_NAME = /[/\\<>:"|?*\u0000-\u001f]/g;

/** The folder offered for a worktree on `branch` of the repository whose main
 *  worktree is `main`: beside it, `<main's name, less .git>-<branch>`. */
export function defaultWorktreePath(main: string, branch: string): string {
  const slashed = main.replace(/\\/g, "/").replace(/\/+$/, "");
  const name = path.posix.basename(slashed).replace(/\.git$/, "");
  return path.posix.join(
    path.posix.dirname(slashed),
    `${name}-${branch.replace(NOT_IN_FOLDER_NAME, "-")}`
  );
}

/** The real path of `folder`, or null when it is not there. */
function realpathOf(folder: string): string | null {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return null;
  }
}

/** Whether a local branch `name` was made since the local branches were
 *  `before`: one git lists now, named as `name` but for case, that was not
 *  among them. Read off the branches git lists, not through a ref lookup,
 *  which on a file system that does not tell case apart finds a loose ref
 *  named but for case that was there all along; and by name but for case,
 *  since such a file system keeps a new `foo/x` in a ref folder `Foo` there
 *  already, which git then lists as `Foo/x` (#615). */
function branchMade(git: SimpleGit, name: string, before: readonly string[]): Promise<boolean> {
  const wanted = name.toLowerCase();
  return git.raw(["for-each-ref", "--format=%(refname)", "refs/heads/"]).then(
    (out) =>
      out
        .split(/\r?\n/)
        .filter((ref) => ref.startsWith("refs/heads/"))
        .map((ref) => ref.slice("refs/heads/".length))
        .some((made) => made.toLowerCase() === wanted && !before.includes(made)),
    () => false
  );
}

/** The folder a new worktree of the repository at `repo` is offered beside:
 *  its main worktree as `listed` first — a bare repository's folder too —
 *  but `repo` itself when that is a git dir with no working tree, as a
 *  submodule's is, kept in the superproject's `.git/modules` (#615). One git
 *  cannot say anything of is taken as listed. */
async function offeredBeside(
  git: SimpleGit,
  listed: readonly WorktreeEntry[],
  repo: string
): Promise<string> {
  const first = listed[0];
  if (first === undefined) return repo;
  if (first.bare) return first.path;
  return (await gitFolderPlace(git, first.path)) === "noWorkTree" ? repo : first.path;
}

/** The worktrees git lists after a change, read to judge it (ADR-0030):
 *  `unread` when git could not list them — the change is then judged by what
 *  git itself answered — and `aborted` when the read was stopped by its abort
 *  signal (#450). */
type Relisted = WorktreeEntry[] | "unread" | "aborted";

/** A line break: what a lock's reason cannot hold. */
const LINE_BREAK = /[\r\n]/;

/** The linked worktree listed at `folder`, or null: not listed, or the main
 *  one — never locked or unlocked. */
function linkedAt(listed: readonly WorktreeEntry[], folder: string): WorktreeEntry | null {
  const at = listed.findIndex((entry) => entry.path === folder);
  return at > 0 ? listed[at] : null;
}

/** Whether the worktree at `folder` is locked in `listed`: not when it is
 *  not listed. */
function lockedIn(listed: readonly WorktreeEntry[], folder: string): boolean {
  return listed.find((entry) => entry.path === folder)?.locked ?? false;
}

/** `rows`, the first under a rule naming their `group`. */
function underRule<T>(rows: PickItem<T>[], group: string): PickItem<T>[] {
  if (rows[0] !== undefined) rows[0].separatorAbove = group;
  return rows;
}

export function createWorktreeCommands(deps: WorktreeCommandsDeps) {
  const { prompts, l10n } = deps;
  /** An add under way: a second is not started meanwhile. */
  let running = false;

  /** Why `folder` is not where a worktree can go, or undefined when it is:
   *  an absolute path, to nothing or an empty folder. */
  const pathRefused = (folder: string): string | undefined => {
    if (folder === "" || !path.isAbsolute(folder)) return l10n.t("worktree.add.pathNotAbsolute");
    let entries: string[];
    try {
      entries = fs.readdirSync(folder);
    } catch (e: unknown) {
      // Not there: where it will be made.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      return l10n.t("worktree.add.pathNotEmpty", folder);
    }
    return entries.length === 0 ? undefined : l10n.t("worktree.add.pathNotEmpty", folder);
  };

  const readBranches = async (git: SimpleGit): Promise<Branches> => {
    const [refs, worktrees, head] = await Promise.all([
      git.raw(["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"]),
      listWorktrees(git),
      git.raw(["symbolic-ref", "--quiet", "--short", "HEAD"]).then(
        (out) => out.trim(),
        () => null
      )
    ]);
    const local: string[] = [];
    const remote: string[] = [];
    for (const ref of refs.split(/\r?\n/)) {
      if (ref.startsWith("refs/heads/")) local.push(ref.slice("refs/heads/".length));
      else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) {
        remote.push(REMOTE_PREFIX + ref.slice("refs/remotes/".length));
      }
    }
    const here = head === "" ? null : head;
    // As the branch facts read it (`loadBranches`): this worktree's own is
    // left out by name, so no path is compared with another spelling of it.
    const checkedOutElsewhere = Object.fromEntries(
      worktrees.flatMap((w) => (w.branch !== null && w.branch !== here ? [[w.branch, w.path]] : []))
    );
    return { local, remote, checkedOutElsewhere, head: here, worktrees };
  };

  /** Why `name` cannot be the new worktree's new branch, or undefined when
   *  it can: invalid, or a local branch already — never reset (`-B`). */
  const nameRefused = (branches: Branches, name: string): string | undefined => {
    if (isRefNameInvalid(name)) return l10n.t("worktree.add.invalidName", name);
    if (branches.local.includes(name)) return l10n.t("worktree.add.branchExists", name);
    return undefined;
  };

  /** A local branch name for the new worktree, asked starting from `value`:
   *  none that is invalid or taken. Undefined when dismissed. */
  const askNewName = async (
    branches: Branches,
    prompt: string,
    value?: string
  ): Promise<string | undefined> => {
    const text = await prompts.input({
      prompt,
      value,
      validate: (typed) => nameRefused(branches, typed.trim())
    });
    // A host answers only text `validate` let through; asked again all the
    // same, so a name taken is never what `worktree add -b` is run with.
    if (text === undefined || nameRefused(branches, text.trim()) !== undefined) return undefined;
    return text.trim();
  };

  /** A local branch made from `remote` (`<remote>/<name>`): asked its name,
   *  starting from the remote's own; one taken already is refused, never
   *  reset (`-B`). */
  const fromRemote = async (branches: Branches, remote: string): Promise<Plan | null> => {
    const slash = remote.indexOf("/");
    const short = slash === -1 ? remote : remote.slice(slash + 1);
    const name = await askNewName(branches, l10n.t("worktree.add.localNamePrompt", short), short);
    if (name === undefined) return null;
    return { newBranch: name, startPoint: remote };
  };

  /** A new branch, and where it starts: `from` unless told otherwise —
   *  HEAD, or the commit a worktree is added from (#513). */
  const newBranch = async (
    branches: Branches,
    from: string = branches.head ?? "HEAD"
  ): Promise<Plan | null> => {
    const name = await askNewName(branches, l10n.t("worktree.add.newBranchPrompt"));
    if (name === undefined) return null;
    const start = await prompts.input({
      prompt: l10n.t("worktree.add.startPointPrompt", name),
      value: from,
      validate: (text) =>
        text.trim() === "" ? l10n.t("worktree.add.invalidName", text) : undefined
    });
    if (start === undefined || start.trim() === "") return null;
    return { newBranch: name, startPoint: start.trim() };
  };

  /** Why no worktree can be added on local branch `name`, said, or
   *  undefined when one can (#616). */
  const branchRefused = (branches: Branches, name: string): string | undefined => {
    const refusal = worktreeRefusedOn(name, branches.head, branches.checkedOutElsewhere);
    if (refusal === null) return undefined;
    return refusal.kind === "head"
      ? l10n.t("worktree.add.branchCheckedOutHere", name)
      : l10n.t("dialog.branchCheckedOutElsewhere", refusal.worktreePath);
  };

  /** What the new worktree checks out, picked: a local branch no worktree
   *  has, a new one, or a local one made from a remote branch. */
  const pickCheckout = async (branches: Branches): Promise<Plan | null> => {
    type Choice = Checkout | "new";
    const free = branches.local.filter(
      (name) => worktreeRefusedOn(name, branches.head, branches.checkedOutElsewhere) === null
    );
    const choice = await prompts.pick<Choice>(
      [
        { label: l10n.t("worktree.add.newBranch"), value: "new" },
        ...underRule<Choice>(
          free.map((name) => ({ label: name, value: { local: name } })),
          l10n.t("worktree.add.localBranches")
        ),
        ...underRule<Choice>(
          branches.remote.map((ref) => ({
            label: ref.slice(REMOTE_PREFIX.length),
            value: { remote: ref.slice(REMOTE_PREFIX.length) }
          })),
          l10n.t("worktree.add.remoteBranches")
        )
      ],
      { placeholder: l10n.t("worktree.add.pickBranch") }
    );
    if (choice === undefined) return null;
    if (choice === "new") return newBranch(branches);
    return planOf(branches, choice);
  };

  /** What `checkout` is run as: a local branch as it is — unless no worktree
   *  can be added on it, which is said, and nothing is asked or run (#616) —
   *  a remote one made a local one. */
  const planOf = (branches: Branches, checkout: Checkout): Promise<Plan | null> => {
    if ("remote" in checkout) return fromRemote(branches, checkout.remote);
    const refused = branchRefused(branches, checkout.local);
    if (refused !== undefined) {
      void prompts.showError(l10n.t("worktree.add.failed") + ": " + refused);
      return Promise.resolve(null);
    }
    return Promise.resolve({ branch: checkout.local });
  };

  /** Run `git worktree add` for `checkout` at `folder`, and read off the
   *  repository whether it went through: the new worktree as git lists it —
   *  `folder` itself when git cannot list them and said it was added — or
   *  null after saying why not. */
  const run = async (
    clientFor: WorktreeCommandsDeps["gitClientFor"],
    git: SimpleGit,
    repo: string,
    folder: string,
    checkout: Plan,
    localBefore: readonly string[]
  ): Promise<string | null> => {
    // What git listed before: a worktree it had registered at `folder`
    // already — its folder gone, an empty one there now — is no new one.
    // Null when git could not list them: which were there is not known.
    const before = await listWorktrees(git).then(
      (listed) => new Set(listed.map((entry) => entry.path)),
      () => null
    );
    const args =
      "branch" in checkout
        ? ["worktree", "add", folder, checkout.branch]
        : ["worktree", "add", "-b", checkout.newBranch, folder, checkout.startPoint];
    const failure = await mutate(repo, args, clientFor);
    // Judged by the worktrees as they are now, not by what git said: one at
    // `folder` that git refused to add counts only if it is known not to have
    // been there before.
    const listed = await relist(git, "worktree.add.failed");
    if (listed === "aborted") return null;
    if (listed === "unread") {
      // What git answered, then: added, at the folder given — git's own
      // spelling of it is not to be had.
      if (failure === null) return folder;
    } else {
      const real = realpathOf(folder);
      const added =
        real === null ? undefined : listed.find((entry) => realpathOf(entry.path) === real);
      if (
        added !== undefined &&
        (failure === null || (before !== null && !before.has(added.path)))
      ) {
        return added.path;
      }
    }
    if (isGitAborted(failure)) {
      deps.logger?.log(`worktree.add.failed: ${failure.message}`);
      return null;
    }
    const gitLine = failure === null ? "" : formatGitError(failure);
    let why: string;
    if ("newBranch" in checkout && (await branchMade(git, checkout.newBranch, localBefore))) {
      // Made by this add — it was checked not to be there — and left behind.
      why = l10n.t("worktree.add.branchLeft", checkout.newBranch) + "\n" + gitLine;
    } else if ("branch" in checkout) {
      const holding = await worktreeHolding(git, checkout.branch).catch(() => null);
      why = holding === null ? gitLine : l10n.t("dialog.branchCheckedOutElsewhere", holding);
    } else {
      why = gitLine;
    }
    void prompts.showError(l10n.t("worktree.add.failed") + ": " + why.trim());
    return null;
  };

  /** Add a worktree to `repo` on what `choose` answers from its branches,
   *  in the folder then asked: its path as git lists it, or null when none
   *  was added — dismissed, refused or failed, which is said. Nothing while
   *  a worktree command runs. */
  const addWith = (
    repo: string,
    choose: (branches: Branches) => Promise<Plan | null>
  ): Promise<string | null> =>
    alone<string | null>(null, async () => {
      const clientFor = deps.addGitClientFor ?? deps.gitClientFor;
      let git: SimpleGit;
      let branches: Branches;
      try {
        // Its folder deleted under the Tab: no client is made for it (#615).
        git = clientFor(repo);
        branches = await readBranches(git);
      } catch (e: unknown) {
        sayFailed("worktree.add.failed", e);
        return null;
      }
      const checkout = await choose(branches);
      if (checkout === null) return null;
      const main = await offeredBeside(git, branches.worktrees, repo);
      const named = "branch" in checkout ? checkout.branch : checkout.newBranch;
      const folder = await prompts.input({
        prompt: l10n.t("worktree.add.pathPrompt", named),
        value: defaultWorktreePath(main, named),
        validate: (text) => pathRefused(text.trim())
      });
      // A host may answer only text `validate` let through; asked again here
      // all the same, since what is there may have changed since.
      if (folder === undefined || pathRefused(folder.trim()) !== undefined) return null;
      return await run(clientFor, git, repo, folder.trim(), checkout, branches.local);
    });

  /** What `work` resolves to, run unless a worktree command is under way:
   *  `idle` then, and nothing is run. */
  const alone = async <T>(idle: T, work: () => Promise<T>): Promise<T> => {
    if (running) return idle;
    running = true;
    try {
      return await work();
    } finally {
      running = false;
    }
  };

  /** The worktrees of `repo`, or null after saying, under `failedKey`, why
   *  git could not list them. */
  const listOrSay = async (git: SimpleGit, failedKey: string): Promise<WorktreeEntry[] | null> => {
    try {
      return await listWorktrees(git);
    } catch (e: unknown) {
      if (isGitAborted(e)) deps.logger?.log(`${failedKey}: ${e.message}`);
      else void prompts.showError(l10n.t(failedKey) + ": " + formatGitError(e));
      return null;
    }
  };

  /** A git client for `repo`, or null after saying, under `failedKey`, why
   *  none was made: its folder deleted under the Tab (#615, #677). */
  const clientOrSay = (repo: string, failedKey: string): SimpleGit | null => {
    try {
      return deps.gitClientFor(repo);
    } catch (e: unknown) {
      sayFailed(failedKey, e);
      return null;
    }
  };

  /** The worktrees of `repo` as git lists them after a change, to judge it
   *  by; a read stopped by its abort signal is logged under `failedKey`:
   *  whoever asked is gone (#450). */
  const relist = async (git: SimpleGit, failedKey: string): Promise<Relisted> => {
    try {
      return await listWorktrees(git);
    } catch (e: unknown) {
      if (!isGitAborted(e)) return "unread";
      deps.logger?.log(`${failedKey}: ${e.message}`);
      return "aborted";
    }
  };

  /** Run `git <args>` on `repo` — on a client `clientFor` makes, the one
   *  lock, unlock and prune run on unless told — inside the host's
   *  `runRepoMutation`; what
   *  git threw, or null — or what the hook threw, refusing to start it once
   *  whoever asked is gone (#450). Whether it went through is the caller's
   *  to read. */
  const mutate = async (
    repo: string,
    args: string[],
    clientFor: WorktreeCommandsDeps["gitClientFor"] = deps.gitClientFor
  ): Promise<unknown> => {
    let failure: unknown = null;
    try {
      await deps.runRepoMutation(repo, async () => {
        try {
          await clientFor(repo).raw(args);
        } catch (e: unknown) {
          failure = e;
        }
      });
    } catch (e: unknown) {
      failure = e;
    }
    return failure;
  };

  /** Say, under `failedKey`, that a change did not go through: git's line
   *  when it gave one, else `why`. A git stopped by its abort signal is
   *  logged instead: whoever asked is gone (#450). */
  const sayFailed = (failedKey: string, failure: unknown, why = ""): void => {
    if (isGitAborted(failure)) {
      deps.logger?.log(`${failedKey}: ${failure.message}`);
      return;
    }
    const line = failure === null ? why : formatGitError(failure);
    void prompts.showError(l10n.t(failedKey) + (line === "" ? "" : ": " + line.trim()));
  };

  /** Why `text` is not a lock's reason, or undefined when it is: one line. */
  const reasonRefused = (text: string): string | undefined =>
    LINE_BREAK.test(text) ? l10n.t("worktree.lock.reasonOneLine") : undefined;

  return {
    /** A worktree command is under way. */
    busy: () => running,

    /**
     * Lock the linked worktree of `repo` that git lists at `folder` — the
     * Tab's own among them — with the one-line reason asked for, none when
     * left empty. Resolves to whether it is locked now, as git lists it; one
     * that is not was said. The main worktree, one locked already and a path
     * git does not list are asked nothing and left as they are.
     */
    lock: (repo: string, folder: string): Promise<boolean> =>
      alone(false, async () => {
        const git = clientOrSay(repo, "worktree.lock.failed");
        if (git === null) return false;
        const listed = await listOrSay(git, "worktree.lock.failed");
        const entry = listed === null ? null : linkedAt(listed, folder);
        if (entry === null || entry.locked) return false;
        const reason = await prompts.input({
          prompt: l10n.t("worktree.lock.reasonPrompt", folder),
          placeholder: l10n.t("worktree.lock.reasonPlaceholder"),
          validate: reasonRefused
        });
        // A host answers only text `validate` let through; asked again all
        // the same, so no reason git would write over two lines is passed.
        if (reason === undefined || reasonRefused(reason) !== undefined) return false;
        const why = reason.trim();
        const failure = await mutate(repo, [
          "worktree",
          "lock",
          ...(why === "" ? [] : ["--reason", why]),
          folder
        ]);
        const after = await relist(git, "worktree.lock.failed");
        if (after === "aborted") return false;
        if (after === "unread" ? failure === null : lockedIn(after, folder)) return true;
        sayFailed("worktree.lock.failed", failure);
        return false;
      }),

    /**
     * Unlock the linked worktree of `repo` that git lists at `folder`, asking
     * nothing. Resolves to whether it is unlocked now, as git lists it; one
     * that is not was said. The main worktree, one not locked and a path git
     * does not list are left as they are.
     */
    unlock: (repo: string, folder: string): Promise<boolean> =>
      alone(false, async () => {
        const git = clientOrSay(repo, "worktree.unlock.failed");
        if (git === null) return false;
        const listed = await listOrSay(git, "worktree.unlock.failed");
        const entry = listed === null ? null : linkedAt(listed, folder);
        if (entry === null || !entry.locked) return false;
        const failure = await mutate(repo, ["worktree", "unlock", folder]);
        const after = await relist(git, "worktree.unlock.failed");
        if (after === "aborted") return false;
        if (after === "unread" ? failure === null : !lockedIn(after, folder)) return true;
        sayFailed("worktree.unlock.failed", failure);
        return false;
      }),

    /**
     * Prune the worktrees of `repo` that git lists as prunable: their folder
     * is not there. `git worktree prune` takes all of them or none, so the
     * question lists every one only to tell, with what pruning means; a
     * locked one is never prunable, and stays. Resolves to whether none of
     * them is listed any more; one that still is was said. With none
     * prunable, nothing is asked.
     */
    prune: (repo: string): Promise<boolean> =>
      alone(false, async () => {
        const git = clientOrSay(repo, "worktree.prune.failed");
        if (git === null) return false;
        const listed = await listOrSay(git, "worktree.prune.failed");
        if (listed === null) return false;
        const prunable = listed
          .filter((entry) => entry.prunable && !entry.locked)
          .map((entry) => entry.path);
        if (prunable.length === 0) return false;
        const answer = await prompts.choose(l10n.t("worktree.prune.confirm"), {
          detail: [
            ...prunable,
            "",
            l10n.t("worktree.prune.folderNotThere"),
            l10n.t("worktree.prune.notComingBack"),
            l10n.t("worktree.prune.lockedStay")
          ].join("\n"),
          actions: [{ label: l10n.t("worktree.prune.confirmYes"), value: true }]
        });
        if (answer !== true) return false;
        const failure = await mutate(repo, ["worktree", "prune"]);
        const after = await relist(git, "worktree.prune.failed");
        if (after === "aborted") return false;
        if (after === "unread") {
          if (failure === null) return true;
          sayFailed("worktree.prune.failed", failure);
          return false;
        }
        // One whose folder came back meanwhile is not prunable, and stays.
        const left = after
          .filter((entry) => entry.prunable && prunable.includes(entry.path))
          .map((entry) => entry.path);
        if (left.length === 0) return true;
        sayFailed("worktree.prune.failed", failure, l10n.t("worktree.prune.left", left.join(", ")));
        return false;
      }),

    /**
     * Add a worktree to `repo`: on `on`, or — none given — one picked. A
     * local branch HEAD is on, or another worktree has, is refused before
     * anything is asked or run (#616). Resolves to the new worktree's path as
     * git lists it (the folder given, when git cannot list them afterwards),
     * or null when none was added: dismissed, refused or failed, which is
     * said. While a worktree command runs, it does nothing.
     */
    add: (repo: string, on: Checkout | null = null): Promise<string | null> =>
      addWith(repo, (branches) => (on === null ? pickCheckout(branches) : planOf(branches, on))),

    /**
     * {@link add} on `name`, a branch as the page names it — as the Branches
     * view lists it, `remotes/<remote>/<name>` for a remote one — made a
     * {@link Checkout} by the local branches read here ({@link checkoutNamed}),
     * or one picked when none is named.
     */
    addNamed: (repo: string, name: string | null): Promise<string | null> =>
      addWith(repo, (branches) =>
        name === null
          ? pickCheckout(branches)
          : planOf(branches, checkoutNamed(branches.local, name))
      ),

    /**
     * Add a worktree to `repo` from `commit` (#513): on a new branch, its
     * name asked, made at `commit` unless the start point asked next is
     * changed. Resolves as {@link add} does, and does nothing while a
     * worktree command runs.
     */
    addAtCommit: (repo: string, commit: string): Promise<string | null> =>
      addWith(repo, (branches) => newBranch(branches, commit))
  };
}
