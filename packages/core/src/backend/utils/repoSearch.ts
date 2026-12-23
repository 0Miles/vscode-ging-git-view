import * as fs from "node:fs/promises";

import { isGitRepository, isUntrustedRepository } from "@ging/core/backend/utils/git";
import { submodulePathsFromGitmodules } from "@ging/core/backend/utils/gitmodules";
import { evalPromises } from "@ging/core/backend/utils/promise";

async function isDirectory(path: string): Promise<boolean> {
  return fs
    .stat(path)
    .then((s) => s.isDirectory())
    .catch(() => false);
}

/** Whether `dir` has a `.git` entry (a directory for a normal clone, or a
 *  gitlink file for a submodule) — one stat, no spawn. It does not prove a
 *  repository (git may not recognise the entry), and unlike `isGitRepository`
 *  it is false for a subfolder of a repository. */
async function hasGitEntry(dir: string): Promise<boolean> {
  return fs
    .stat(dir + "/.git")
    .then(() => true)
    .catch(() => false);
}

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
    (await hasGitEntry(dir)) ? dir : null
  );
  return checks.filter((d): d is string => d !== null);
}

/** Told a folder a search walked, and the names of the folders in it. */
type OnRead = (folder: string, names: string[]) => void;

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
 * names of the folders seen in it, and `.git` where it has one git takes for
 * no repository (#766).
 */
export function searchDirectoryForRepos(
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
  return search(directory, maxDepth, isRepository, knownRepoPaths, !onlyBelow, onRead);
}

async function search(
  directory: string,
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
  const hasEntry = await hasGitEntry(directory);
  const isRepo = (askGit || hasEntry) && (await isRepository(directory));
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

  const dirs: string[] = [];
  for (let i = 0; i < dirContents.length; i++) {
    if (dirContents[i] !== ".git" && (await isDirectory(directory + "/" + dirContents[i]))) {
      dirs.push(directory + "/" + dirContents[i]);
    }
  }

  // One that came since it was looked for has not been asked about.
  onRead?.(directory, [
    ...(hasEntry ? [".git"] : []),
    ...dirs.map((dir) => dir.slice(directory.length + 1))
  ]);

  const results = await evalPromises(dirs, 2, (dir) =>
    search(dir, maxDepth - 1, isRepository, knownRepoPaths, false, onRead)
  );
  return results.flat();
}
