/**
 * Adding a worktree to a repository (#509), asked through the host's
 * `Prompts` as the remote commands are: which branch — one of its local
 * branches no worktree has checked out, a new one from a start point, or a
 * local one made from a remote branch — then where, then `git worktree add`
 * inside the host's `runRepoMutation`. Whether it went through is read off the
 * repository afterwards (ADR-0030): whether the new folder is among its
 * worktrees, and, for a new branch, whether the branch was made. The desktop
 * host switches its Tab to the worktree it answers.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { worktreeHolding } from "@ging/core/backend/actions/branch";
import { listWorktrees } from "@ging/core/backend/queries/listWorktrees";
import { formatGitError, isGitAborted } from "@ging/core/backend/utils/gitError";
import type { CommandKitDeps, MutationDeps } from "@ging/core/extension/commandKit";
import type { PickItem, Prompts } from "@ging/core/host/ports";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import { REMOTE_PREFIX, splitRemoteRef } from "@ging/shared/backend/utils/branchRef";
import { isRefNameInvalid } from "@ging/shared/backend/utils/refName";

export type WorktreeCommandsDeps = Pick<CommandKitDeps, "l10n" | "gitClientFor" | "logger"> &
  MutationDeps & {
    prompts: Pick<Prompts, "pick" | "input" | "showError">;
  };

export type WorktreeCommands = ReturnType<typeof createWorktreeCommands>;

/** What the new worktree checks out: a local branch as it is, a new branch
 *  made at `startPoint` (`-b`). */
type Checkout = { branch: string } | { newBranch: string; startPoint: string };

/** The branches a worktree could be added on, as git has them now. */
type Branches = {
  /** Local branch names. */
  local: string[];
  /** Remote branches, in the branch-list format (`remotes/origin/x`). */
  remote: string[];
  /** Local branches a worktree has checked out, this one's among them. */
  checkedOut: Set<string>;
  /** The branch checked out here, or null when detached. */
  head: string | null;
  worktrees: WorktreeEntry[];
};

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

/** Whether the local branch `name` exists now. */
function branchMade(git: SimpleGit, name: string): Promise<boolean> {
  return git.raw(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).then(
    (out) => out.trim() !== "",
    () => false
  );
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
    const checkedOut = new Set(worktrees.flatMap((w) => (w.branch === null ? [] : [w.branch])));
    return { local, remote, checkedOut, head: head === "" ? null : head, worktrees };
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

  /** A local branch made from `remoteRef`: asked its name, starting from the
   *  remote's own; one taken already is refused, never reset (`-B`). */
  const fromRemote = async (branches: Branches, remoteRef: string): Promise<Checkout | null> => {
    const short = splitRemoteRef(remoteRef)?.name ?? remoteRef;
    const name = await askNewName(branches, l10n.t("worktree.add.localNamePrompt", short), short);
    if (name === undefined) return null;
    return { newBranch: name, startPoint: remoteRef.slice(REMOTE_PREFIX.length) };
  };

  /** A new branch, and where it starts: HEAD unless told otherwise. */
  const newBranch = async (branches: Branches): Promise<Checkout | null> => {
    const name = await askNewName(branches, l10n.t("worktree.add.newBranchPrompt"));
    if (name === undefined) return null;
    const start = await prompts.input({
      prompt: l10n.t("worktree.add.startPointPrompt", name),
      value: branches.head ?? "HEAD",
      validate: (text) =>
        text.trim() === "" ? l10n.t("worktree.add.invalidName", text) : undefined
    });
    if (start === undefined || start.trim() === "") return null;
    return { newBranch: name, startPoint: start.trim() };
  };

  /** What the new worktree checks out, picked: a local branch no worktree
   *  has, a new one, or a local one made from a remote branch. */
  const pickCheckout = async (branches: Branches): Promise<Checkout | null> => {
    type Choice = { local: string } | { remote: string } | "new";
    const free = branches.local.filter((name) => !branches.checkedOut.has(name));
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
            value: { remote: ref }
          })),
          l10n.t("worktree.add.remoteBranches")
        )
      ],
      { placeholder: l10n.t("worktree.add.pickBranch") }
    );
    if (choice === undefined) return null;
    if (choice === "new") return newBranch(branches);
    if ("remote" in choice) return fromRemote(branches, choice.remote);
    return { branch: choice.local };
  };

  /** What `start` — a branch the page named, as the Branches view lists it
   *  — checks out: a local branch as it is, a remote one made a local one. */
  const checkoutOf = (branches: Branches, start: string): Promise<Checkout | null> =>
    start.startsWith(REMOTE_PREFIX)
      ? fromRemote(branches, start)
      : Promise.resolve({ branch: start });

  /** Run `git worktree add` for `checkout` at `folder`, and read off the
   *  repository whether it went through: the new worktree as git lists it,
   *  or null after saying why not. */
  const run = async (repo: string, folder: string, checkout: Checkout): Promise<string | null> => {
    const git = deps.gitClientFor(repo);
    // What git listed before: a worktree it had registered at `folder`
    // already — its folder gone, an empty one there now — is no new one.
    const before = new Set(
      (await listWorktrees(git).catch(() => [] as WorktreeEntry[])).map((entry) => entry.path)
    );
    const args =
      "branch" in checkout
        ? ["worktree", "add", folder, checkout.branch]
        : ["worktree", "add", "-b", checkout.newBranch, folder, checkout.startPoint];
    let failure: unknown = null;
    await deps.runRepoMutation(repo, async () => {
      try {
        await deps.gitClientFor(repo).raw(args);
      } catch (e: unknown) {
        failure = e;
      }
    });
    // Judged by the worktrees as they are now, not by what git said: one at
    // `folder` that git refused to add counts only if it was not there before.
    const real = realpathOf(folder);
    const listed = await listWorktrees(git).catch(() => [] as WorktreeEntry[]);
    const added =
      real === null ? undefined : listed.find((entry) => realpathOf(entry.path) === real);
    if (added !== undefined && (failure === null || !before.has(added.path))) return added.path;
    if (isGitAborted(failure)) {
      deps.logger?.log(`worktree.add.failed: ${failure.message}`);
      return null;
    }
    const gitLine = failure === null ? "" : formatGitError(failure);
    let why: string;
    if ("newBranch" in checkout && (await branchMade(git, checkout.newBranch))) {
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

  return {
    /** An add is under way. */
    busy: () => running,

    /**
     * Add a worktree to `repo`: on `start`, a branch as the Branches view
     * lists it (`remotes/<remote>/<name>` for a remote one), or — none named
     * — one picked. Resolves to the new worktree's path as git lists it, or
     * null when none was added: dismissed, refused or failed, which is said.
     * While one runs, another does nothing.
     */
    async add(repo: string, start: string | null = null): Promise<string | null> {
      if (running) return null;
      running = true;
      try {
        const git = deps.gitClientFor(repo);
        let branches: Branches;
        try {
          branches = await readBranches(git);
        } catch (e: unknown) {
          void prompts.showError(l10n.t("worktree.add.failed") + ": " + formatGitError(e));
          return null;
        }
        const checkout =
          start === null ? await pickCheckout(branches) : await checkoutOf(branches, start);
        if (checkout === null) return null;
        const main = branches.worktrees[0]?.path ?? repo;
        const named = "branch" in checkout ? checkout.branch : checkout.newBranch;
        const folder = await prompts.input({
          prompt: l10n.t("worktree.add.pathPrompt", named),
          value: defaultWorktreePath(main, named),
          validate: (text) => pathRefused(text.trim())
        });
        // A host may answer only text `validate` let through; asked again here
        // all the same, since what is there may have changed since.
        if (folder === undefined || pathRefused(folder.trim()) !== undefined) return null;
        return await run(repo, folder.trim(), checkout);
      } finally {
        running = false;
      }
    }
  };
}
