import * as fs from "node:fs/promises";

import { isGitRepository, isUntrustedRepository } from "@ging/core/backend/utils/git";
import { submodulePathsFromGitmodules } from "@ging/core/backend/utils/gitmodules";
import { evalPromises } from "@ging/core/backend/utils/promise";

/** Which folder `path` names, through a link, or which `.git`, which may be a
 *  file — one deleted and made anew is another, though at the same path — or
 *  null when it names none. The time it was made as well as its inode: a file
 *  system may give a new folder the inode of one just deleted. */
export async function folderIdentity(path: string): Promise<string | null> {
  const stat = await fs.stat(path, { bigint: true }).catch(() => null);
  if (stat === null || !(stat.isDirectory() || path.endsWith("/.git"))) return null;
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

/** The `.git` entry of `dir` (a directory for a normal clone, or a gitlink
 *  file for a submodule), or null when it has none — one stat, no spawn. It
 *  does not prove a repository (git may not recognise the entry), and unlike
 *  `isGitRepository` it says none for a subfolder of a repository. */
const gitEntry = (dir: string): Promise<string | null> => folderIdentity(dir + "/.git");

/**
 * Resolve the git submodules declared in `repo`'s `.gitmodules` to their repo
 * roots, keeping only the ones that are actually initialised (have a
 * `.git` entry at the declared path), in declaration order.
 */
async function submoduleRepos(repo: string): Promise<string[]> {
  const content = await fs.readFile(repo + "/.gitmodules", { encoding: "utf8" }).catch(() => null);
  if (content === null) return [];
  const dirs = submodulePathsFromGitmodules(content).map((p) => repo + "/" + p);
  const checks = await evalPromises(dirs, 2, async (dir) =>
    (await gitEntry(dir)) === null ? null : dir
  );
  return checks.filter((d): d is string => d !== null);
}

/** Told a folder a search walked, which one it `was` (`folderIdentity`), and
 *  the folders in it by name, each with its own. */
type OnRead = (folder: string, read: { was: string; inside: ReadonlyMap<string, string> }) => void;

/**
 * The repositories in `directory` and up to `maxDepth` folders below it, each
 * with the initialised submodules its `.gitmodules` declares. Folders in or
 * under `knownRepoPaths` are skipped.
 *
 * Git is asked about `directory` itself, so a search that starts anywhere
 * inside a working tree finds it. Below the start, only folders with a `.git`
 * entry are asked about, a spawn apiece. That misses folders that reach into a
 * working tree without one: a junction or symlink to a repository's subfolder,
 * or a `core.worktree` pointing into the walked tree.
 *
 * With `onlyBelow`, the start is asked about as the folders below it are: one
 * without a `.git` entry is walked though it lies inside a working tree, whose
 * repository is not among those found (#765). With `untrusted`, what is found
 * may be nobody's the user knows: git is asked by `isUntrustedRepository`.
 * `onRead` is told each folder walked, one before those below it, with the
 * folders seen in it, and `.git` where it has one git takes for no repository
 * (#766).
 */
export async function searchDirectoryForRepos(
  directory: string,
  maxDepth: number,
  gitPath: string,
  knownRepoPaths: string[],
  {
    onlyBelow = false,
    untrusted = false,
    onRead
  }: { onlyBelow?: boolean; untrusted?: boolean; onRead?: OnRead } = {}
): Promise<string[]> {
  const ask = untrusted ? isUntrustedRepository : isGitRepository;
  const isRepository = (folder: string) => ask(folder, gitPath);
  const was = onRead === undefined ? null : await folderIdentity(directory);
  return search(directory, was, maxDepth, isRepository, knownRepoPaths, !onlyBelow, onRead);
}

async function search(
  directory: string,
  was: string | null,
  maxDepth: number,
  isRepository: (folder: string) => Promise<boolean>,
  knownRepoPaths: string[],
  askGit: boolean,
  onRead?: OnRead
): Promise<string[]> {
  if (knownRepoPaths.some((r) => directory === r || directory.startsWith(r + "/"))) {
    return [];
  }

  // A `.git` entry git does not take for a repository (an empty folder, say)
  // is not one, and the walk goes on below it.
  const entry = await gitEntry(directory);
  const isRepo = (askGit || entry !== null) && (await isRepository(directory));
  if (isRepo) {
    // Also surface any git submodules declared in the repo's .gitmodules.
    return [directory, ...(await submoduleRepos(directory))];
  }

  if (maxDepth <= 0) {
    return [];
  }

  const dirContents = await fs.readdir(directory).catch(() => null);
  if (dirContents === null) {
    return [];
  }

  const dirs = new Map<string, string>();
  for (const name of dirContents) {
    if (name === ".git") continue;
    const identity = await folderIdentity(directory + "/" + name);
    if (identity !== null) dirs.set(name, identity);
  }

  // Not a `.git` that came since it was looked for: git was not asked.
  const inside = entry === null ? dirs : new Map([[".git", entry], ...dirs]);
  if (was !== null) onRead?.(directory, { was, inside });

  const results = await evalPromises([...dirs], 2, ([name, one]) =>
    search(directory + "/" + name, one, maxDepth - 1, isRepository, knownRepoPaths, false, onRead)
  );
  return results.flat();
}
