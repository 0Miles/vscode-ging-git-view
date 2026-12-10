import { expect, it, vi } from "vitest";

import { createBuiltinRepoMirror } from "@ging/vscode/extension/builtinRepoMirror";

// A disk where everything under /stuck is on a share gone away: a look there
// never answers. Elsewhere a repository's `.git` is there, and its folder.
vi.mock("@ging/core/backend/utils/path", () => ({
  doesPathExist: (p: string) =>
    p.startsWith("/stuck") ? new Promise<boolean>(() => {}) : Promise.resolve(true)
}));

/** Whether `promise` settles within `ms`. */
const settlesWithin = (promise: Promise<unknown>, ms: number) =>
  Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))
  ]);

it("puts back the open repositories though a look at one built-in git has closed never answered (#623 review F2)", async () => {
  const known = new Set<string>();
  const manager = {
    addRepos: (repos: readonly string[]) =>
      repos.filter((repo) => !known.has(repo) && Boolean(known.add(repo))).length > 0,
    sendRepos: () => {}
  };
  const open = ["/stuck/repo", "/ok/repo"];
  const mirror = createBuiltinRepoMirror(manager, () => open);
  mirror.mirror();
  // Built-in git closes the repository on the share gone away; the workspace
  // watcher has removed both.
  open.splice(0, open.length, "/ok/repo");
  known.clear();

  expect(await settlesWithin(mirror.restore(), 1000)).toBe(true);
  expect([...known]).toEqual(["/ok/repo"]);
});
