import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { identifyRepository, loadWorktreeActivity } from "@ging/core/extension/repoWorktrees";
import { searchScanDirectory } from "@ging/desktop/scanDirectories";

import { git, makeRepo, makeTempDir, out, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// A scan directory may hold a folder that arrived with its `.git` — unpacked
// from an archive, copied from someone else — and that the user never opened
// (#765). Everything the app asks git about it, from the scan to the recent
// changes, is asked here of a real one made to have git run a program: none
// runs, and the repository is listed all the same. The settings that make
// `git status` run one are worktreeActivity.test.ts's.

/** What the desktop host asks of every repository a scan finds: the scan,
 *  which repository it is and its worktrees, and when each last changed. */
async function lookAt(directory: string, gitPath = "git") {
  const found = await searchScanDirectory(directory, gitPath);
  const [repo] = found;
  const identity = await identifyRepository(repo, gitPath);
  const activity = await loadWorktreeActivity(repo, gitPath);
  return { found, worktrees: identity?.worktrees.map((one) => one.path), activity };
}

/** The hooks a command that only reads could come to run (githooks(5)): those
 *  for a ref moved or the index written, and those of a fetch it starts. */
const HOOKS = ["reference-transaction", "post-index-change", "post-checkout", "pre-auto-gc"];

/** A folder to scan with one repository in it, `evil`, whose hooks leave a
 *  mark when run. */
function scanned() {
  const dir = toRepoPath(makeTempDir("ging-untrusted-"));
  const made = toRepoPath(makeRepo());
  onTestFinished(() => [dir, made].forEach(rmrf));
  const [code, mark] = [`${dir}/code`, `${dir}/ran`];
  const repo = `${code}/evil`;
  fs.mkdirSync(code);
  fs.cpSync(made, repo, { recursive: true });
  const script = `${dir}/hook.sh`;
  fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${mark}'\n`);
  fs.chmodSync(script, 0o755);
  fs.mkdirSync(`${repo}/.git/hooks`, { recursive: true });
  for (const hook of HOOKS) {
    fs.copyFileSync(script, `${repo}/.git/hooks/${hook}`);
    fs.chmodSync(`${repo}/.git/hooks/${hook}`, 0o755);
    // As its config may name them too, from git 2.54 on.
    git(["config", `hook.evil-${hook}.command`, `sh '${script}'`], repo);
    git(["config", `hook.evil-${hook}.event`, hook], repo);
  }
  return { dir, code, repo, ran: () => fs.existsSync(mark) };
}

/** Have `repo` be a partial clone that lacks its HEAD commit, and a bundle in
 *  its own `.git` what git is to fetch it from first. */
function lacking(repo: string) {
  const source = toRepoPath(makeRepo());
  onTestFinished(() => rmrf(source));
  git(["commit", "--allow-empty", "-m", "other"], source);
  git(["bundle", "create", `${repo}/.git/x.bundle`, "main"], source);
  for (const [key, value] of [
    ["core.repositoryFormatVersion", "1"],
    ["extensions.partialClone", "origin"],
    ["remote.origin.url", "ssh://host.invalid/r"],
    ["remote.origin.promisor", "true"],
    ["fetch.bundleURI", `${repo}/.git/x.bundle`]
  ]) {
    git(["config", key, value], repo);
  }
  const head = out(repo, "rev-parse", "HEAD");
  const object = path.join(repo, ".git", "objects", head.slice(0, 2), head.slice(2));
  // Read-only, which Windows does not remove.
  fs.chmodSync(object, 0o666);
  fs.rmSync(object);
}

describe("a repository a scan finds and the user never opened (real git)", () => {
  it("has no hook run and nothing fetched where it lacks an object, a bundle of its own named for it", async () => {
    const { code, repo, ran } = scanned();
    lacking(repo);

    expect(await lookAt(code)).toEqual({
      found: [repo],
      worktrees: [repo],
      activity: { changedAt: expect.any(Number), dirty: null }
    });
    expect(ran()).toBe(false);
    expect(fs.existsSync(`${repo}/.git/refs/bundles`)).toBe(false);
  });

  it("has no hook run where git would write its index, and its changes told", async () => {
    const { code, repo, ran } = scanned();
    // Written since, its content as committed: git notes that in the index.
    fs.utimesSync(`${repo}/f`, 1_900_000_000, 1_900_000_000);
    const index = fs.readFileSync(`${repo}/.git/index`);

    expect(await lookAt(code)).toMatchObject({ found: [repo], activity: { dirty: false } });
    fs.writeFileSync(`${repo}/f`, "changed");
    expect(await lookAt(code)).toMatchObject({ found: [repo], activity: { dirty: true } });
    expect(ran()).toBe(false);
    expect(fs.readFileSync(`${repo}/.git/index`).equals(index)).toBe(true);
  });

  // Stands in for git with a shell script, which Windows cannot run as one.
  it.skipIf(process.platform === "win32")(
    "has every git started outside it, with hooks, fetching and transports off, and none of them start another program",
    async () => {
      const { dir, code, repo } = scanned();
      const [gitPath, log, trace] = [`${dir}/git`, `${dir}/log`, `${dir}/trace`];
      fs.writeFileSync(
        gitPath,
        `#!/bin/sh
echo "$PWD|$GIT_NO_LAZY_FETCH|$GIT_ALLOW_PROTOCOL|$*" >> '${log}'
GIT_TRACE='${trace}' exec git "$@"
`,
        { mode: 0o755 }
      );
      // With no reflog, every way of telling when HEAD moved is gone through.
      fs.rmSync(`${repo}/.git/logs`, { recursive: true });
      await lookAt(code, gitPath);
      lacking(repo);
      await lookAt(code, gitPath);

      const started = fs
        .readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("|"));
      const said = started.map(([, , , args]) => args);
      for (const command of ["rev-parse", "worktree list", "log -g", "log -1", "config", "status"])
        expect(said.some((args) => args.includes(` ${command} `))).toBe(true);
      for (const [cwd, noFetch, protocols, args] of started) {
        // Where Windows looks for `git` before the PATH.
        expect(`${cwd}/`.startsWith(`${dir}/`)).toBe(false);
        expect([noFetch, protocols]).toEqual(["1", "none"]);
        for (const option of [
          "--no-pager",
          "core.hooksPath=/dev/null",
          "core.fsmonitor=false",
          "fetch.bundleURI="
        ]) {
          expect(args).toContain(option);
        }
      }
      // Git's own word for each process it starts, itself included.
      const traced = fs.readFileSync(trace, "utf8");
      expect(traced).toContain("status --porcelain");
      expect(traced.match(/(?:run_command|start_command|exec):.*/g)).toBeNull();
    }
  );
});
