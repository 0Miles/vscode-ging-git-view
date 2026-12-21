/* What a launch's repository argument opens (#388), and a folder the user
 * points at (#394). */

import * as fs from "node:fs";
import * as path from "node:path";

import { gitFolderPlaceFor, workingTreeRoot } from "@ging/core/backend/utils/git";
import { isUsableRepoPathAsync } from "@ging/core/backend/utils/repoPath";

/** Why a path opens no repository: it is not a folder that is there (deleted,
 *  or on a disk not mounted now — nothing tells the two apart); it is one,
 *  in no repository; or it is a repository with no working tree to show (a
 *  bare one, or a `.git` folder). */
export type Unusable = "missing" | "notRepository" | "noWorkTree";

/** The repository to open, or the path that named none and why. */
export type RepoToOpen = { repo: string } | { unusable: string; why: Unusable };

/**
 * The repository `requested` names: first held to the test a stored Current
 * repository is held to (`resolveCurrentRepo`: a folder that is there —
 * asked without holding the main process, as the recent list asks it), then
 * to git's, which answers with the top of the working tree the folder is in.
 * So a folder inside a repository opens the repository — the graph's paths
 * are relative to its top — and comes back spelled as git spells it, which is
 * how every repository the graph knows is spelled.
 *
 * A path that fails either test is `unusable`: the webview is never handed a
 * repository it cannot load (`selectRepo` would only drop it again).
 */
export async function repoToOpen(requested: string, gitPath: string): Promise<RepoToOpen> {
  const folder = requested !== "" && (await isUsableRepoPathAsync(requested)) ? requested : null;
  if (folder === null) return { unusable: requested, why: "missing" };
  const repo = await workingTreeRoot(folder, gitPath);
  if (repo !== null) return { repo };
  // Asked only when it opens nothing: one more git, for what to say.
  const place = await gitFolderPlaceFor(folder, gitPath);
  return { unusable: requested, why: place === "noWorkTree" ? "noWorkTree" : "notRepository" };
}

/** How many of a folder's subfolders `reposInSubfolders` asks git about at
 *  once. */
const SUBFOLDER_CHECKS_AT_ONCE = 8;

/**
 * The repositories right inside `folder` — one level down, no deeper — as
 * `repoToOpen` names them, in the order of their folders' names: what Open
 * Folder offers instead when `folder` is in no repository itself. Only a
 * subfolder with a `.git` of its own is asked of git, so a folder of many
 * plain subfolders costs no git at all; one git takes for the top of its own
 * working tree is kept (a `.git` it does not take — a broken one, or a bare
 * repository's — is passed over). Empty when `folder` cannot be read.
 */
export async function reposInSubfolders(folder: string, gitPath: string): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  const withGit: string[] = [];
  for (const name of names) {
    const sub = path.join(folder, name);
    // A subfolder, a symlink to one included, holding a `.git` folder or file.
    // eslint-disable-next-line no-await-in-loop -- cheap stats, in name order
    if ((await isFolder(sub)) && (await exists(path.join(sub, ".git")))) withGit.push(sub);
  }
  const repos: (string | null)[] = [];
  for (let start = 0; start < withGit.length; start += SUBFOLDER_CHECKS_AT_ONCE) {
    // eslint-disable-next-line no-await-in-loop -- a few gits at a time, not all at once
    const answers = await Promise.all(
      withGit.slice(start, start + SUBFOLDER_CHECKS_AT_ONCE).map(async (sub) => {
        const target = await repoToOpen(sub, gitPath);
        // Its own working tree's top, not one around it.
        return "repo" in target && (await sameFolder(target.repo, sub)) ? target.repo : null;
      })
    );
    repos.push(...answers);
  }
  return [...new Set(repos.filter((repo): repo is string => repo !== null))];
}

async function isFolder(target: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.promises.access(target);
    return true;
  } catch {
    return false;
  }
}

/** Whether git's `repo` is the folder `sub`, however either is spelled: its
 *  separators, a drive letter's case, or a symlink on the way. */
async function sameFolder(repo: string, sub: string): Promise<boolean> {
  const real = (p: string) => fs.promises.realpath(p).catch(() => path.resolve(p));
  const [a, b] = await Promise.all([real(repo), real(sub)]);
  return process.platform === "win32" || process.platform === "darwin"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}
