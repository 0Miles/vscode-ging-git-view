import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import * as esbuild from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { gitClientFactory } from "@ging/core/backend/gitClient";
import { AskpassManager } from "@ging/core/extension/askpass/askpassManager";
import { createFetchService } from "@ging/core/extension/fetchService";
import type { Prompts } from "@ging/core/host/ports";

import {
  fakePorts,
  git,
  makeRepo,
  makeTempDir,
  rev,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

// The auto-fetch timer asks nobody (#532): a remote that needs an answer — a
// key's passphrase, a host key ssh does not know, a password — fails the
// tick, told only in the log, while the user's own Fetch still asks. Driven
// with real git, GING's askpass server and helper (built from the sources the
// apps ship), and a stand-in for ssh that asks the way ssh(1) does: through
// SSH_ASKPASS when SSH_ASKPASS_REQUIRE is `force`, and never under
// `BatchMode=yes` (ssh_config(5)).

const MINUTE = 60_000;
const SETTLE_MS = 20_000;

/** The helper folder an app ships: `askpass.sh` beside a bundled
 *  `askpassMain.js`. */
let helperDir: string;

beforeAll(async () => {
  helperDir = fs.mkdtempSync(path.join(os.tmpdir(), "ging-autofetch-"));
  const askpassMain = path.resolve(__dirname, "../../src/extension/askpass/askpassMain.ts");
  await esbuild.build({
    entryPoints: [askpassMain],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    outfile: path.join(helperDir, "askpassMain.js"),
    logLevel: "silent"
  });
  fs.copyFileSync(
    path.join(path.dirname(askpassMain), "askpass.sh"),
    path.join(helperDir, "askpass.sh")
  );
  fs.chmodSync(path.join(helperDir, "askpass.sh"), 0o755);
}, 60_000);

afterAll(() => fs.rmSync(helperDir, { recursive: true, force: true }));

afterEach(() => {
  vi.useRealTimers();
});

/** What ssh asks for, and what it says when it cannot. */
const SSH_CASES = [
  {
    name: "an unknown host key",
    prompt:
      "The authenticity of host 'example.invalid (192.0.2.1)' can't be established.\n" +
      "ED25519 key fingerprint is SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU.\n" +
      "Are you sure you want to continue connecting (yes/no/[fingerprint])? ",
    refusal: "Host key verification failed."
  },
  {
    name: "a key's passphrase",
    prompt: "Enter passphrase for key '/home/u/.ssh/id_ed25519': ",
    refusal: "git@example.invalid: Permission denied (publickey)."
  }
];

/** `text` as one word for sh. */
const quote = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'";

/** A stand-in for ssh named `ssh` (so git passes it ssh's options), which
 *  writes each argument it got on a line of `args`, then asks `prompt` as
 *  ssh would and fails with `refusal` whatever the answer: there is no server. */
function fakeSsh(prompt: string, refusal: string) {
  const dir = makeTempDir("ging-fake-ssh-");
  onTestFinished(() => rmrf(dir));
  const args = path.join(dir, "args");
  const script = path.join(dir, "ssh");
  fs.writeFileSync(
    script,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$@" >> ${quote(args)}`,
      // git's probe of which ssh this is (`ssh -G <host>`): OpenSSH's.
      'for a in "$@"; do [ "$a" = -G ] && exit 0; done',
      'for a in "$@"; do',
      `  if [ "$a" = BatchMode=yes ]; then echo ${quote(refusal)} >&2; exit 255; fi`,
      "done",
      'if [ -n "$SSH_ASKPASS" ] && [ "$SSH_ASKPASS_REQUIRE" = force ]; then',
      `  "$SSH_ASKPASS" ${quote(prompt)} > /dev/null`,
      "fi",
      `echo ${quote(refusal)} >&2`,
      "exit 255",
      ""
    ].join("\n")
  );
  fs.chmodSync(script, 0o755);
  return { script, args: () => fs.readFileSync(args, "utf8").split("\n").slice(0, -1) };
}

/** A stand-in for ssh that serves: it runs the command git hands it (its
 *  last argument, `git-upload-pack '<path>'`) on this machine. It refuses,
 *  as ssh refuses a key the server does not take, a command that does not
 *  name `only`, when given. */
function servingSsh(only?: string) {
  const dir = makeTempDir("ging-serving-ssh-");
  onTestFinished(() => rmrf(dir));
  const script = path.join(dir, "ssh");
  fs.writeFileSync(
    script,
    [
      "#!/bin/sh",
      'for a in "$@"; do [ "$a" = -G ] && exit 0; last=$a; done',
      ...(only === undefined
        ? []
        : [
            `case "$last" in *${only}*) ;; *)`,
            '  echo "git@example.invalid: Permission denied (publickey)." >&2; exit 255;;',
            "esac"
          ]),
      // The repository on the other end is the one the command names.
      "unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_PREFIX",
      'exec sh -c "$last"',
      ""
    ].join("\n")
  );
  fs.chmodSync(script, 0o755);
  return script;
}

/** A git remote over HTTP that wants a username and password. */
async function passwordServer() {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="test"' });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/repo.git`;
}

/** A fetch service over a repository whose `origin` is `url`, its git run
 *  with GING's askpass, whose prompts are counted and dismissed. */
function setUp(url: string, gitEnv: NodeJS.ProcessEnv = {}) {
  const repo = makeRepo();
  onTestFinished(() => rmrf(repo));
  git(["remote", "add", "origin", url], repo);
  // No credential helper of the machine's answers instead.
  git(["config", "credential.helper", ""], repo);

  const asked: string[] = [];
  const askpass = new AskpassManager(
    {
      input: async ({ placeholder }) => {
        asked.push(`input: ${placeholder ?? ""}`);
        return undefined;
      },
      choose: (async (message: string) => {
        asked.push(`choose: ${message}`);
        return undefined;
      }) as Prompts["choose"]
    },
    helperDir,
    { env: {} }
  );
  onTestFinished(() => askpass.dispose());

  const { ports, calls } = fakePorts();
  const logged: string[] = [];
  /** How many fetches inside the hook have ended. */
  let settled = 0;
  const service = createFetchService({
    config: {
      fetchAndPrune: () => false,
      fetchAndPruneTags: () => false,
      autoFetchEnabled: () => true,
      autoFetchIntervalMinutes: () => 1
    },
    prompts: ports.prompts,
    l10n: ports.l10n,
    logger: { log: (line) => logged.push(line) },
    // Its fetches go through `networkGit`.
    gitClientFor: (target) => gitClientFactory(target, "git").getInstance(),
    currentRepo: () => repo,
    repoSource: { getRepos: () => ({ [repo]: { columnWidths: null } }) },
    runRepoMutation: async (_repo, work) => {
      try {
        await work();
      } finally {
        settled += 1;
      }
    },
    networkGit: { gitPath: () => "git", gitEnv: { ...askpass.getEnv(), ...gitEnv } }
  });
  onTestFinished(() => service.dispose());
  /** What was said to the user. */
  const said = () => calls.filter(([name]) => name === "showError" || name === "showInformation");

  /** One tick of the timer, settled. */
  const tick = async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    service.restartAutoFetch();
    vi.advanceTimersByTime(MINUTE);
    service.dispose();
    await expect.poll(() => settled, { timeout: SETTLE_MS }).toBe(1);
  };
  return { repo, service, asked, logged, said, tick };
}

describe.skipIf(process.platform === "win32")("an auto-fetch from a remote that would ask", () => {
  describe.each(SSH_CASES)("over ssh, for $name", ({ prompt, refusal }) => {
    it("asks nobody, says nothing, and logs why it failed", async () => {
      const ssh = fakeSsh(prompt, refusal);
      const h = setUp("ssh://git@example.invalid/repo.git");
      git(["config", "core.sshCommand", ssh.script], h.repo);

      await h.tick();

      expect(h.asked).toEqual([]);
      expect(h.said()).toEqual([]);
      expect(h.logged).toEqual([expect.stringContaining(refusal)]);
    }, 40_000);

    it("is asked, by the user's own Fetch", async () => {
      const ssh = fakeSsh(prompt, refusal);
      const h = setUp("ssh://git@example.invalid/repo.git");
      git(["config", "core.sshCommand", ssh.script], h.repo);

      await h.service.fetchCommand();

      expect(h.asked).toHaveLength(1);
      expect(h.asked[0]).toContain(prompt.split("\n")[0]);
      expect(h.said()).toEqual([["showError", expect.stringContaining(refusal)]]);
    }, 40_000);
  });

  it("runs ssh in BatchMode after the options of the repository's core.sshCommand", async () => {
    const ssh = fakeSsh(SSH_CASES[0].prompt, SSH_CASES[0].refusal);
    const h = setUp("ssh://git@example.invalid/repo.git");
    git(["config", "core.sshCommand", `${ssh.script} -i /keys/id_test`], h.repo);

    await h.tick();

    expect(ssh.args().slice(0, 4)).toEqual(["-i", "/keys/id_test", "-o", "BatchMode=yes"]);
    expect(h.asked).toEqual([]);
  }, 40_000);

  it("runs ssh in BatchMode after the options of the GIT_SSH_COMMAND its git is given", async () => {
    const ssh = fakeSsh(SSH_CASES[0].prompt, SSH_CASES[0].refusal);
    const h = setUp("ssh://git@example.invalid/repo.git", {
      GIT_SSH_COMMAND: `${ssh.script} -i /keys/id_env`
    });
    git(["config", "core.sshCommand", "/nowhere/ssh -i /keys/id_config"], h.repo);

    await h.tick();

    expect(ssh.args().slice(0, 4)).toEqual(["-i", "/keys/id_env", "-o", "BatchMode=yes"]);
    expect(h.asked).toEqual([]);
  }, 40_000);

  // #532 review 1: one GIT_SSH_COMMAND for the whole fetch would reach the
  // submodules `fetch --all` recurses into, over their own core.sshCommand.
  it("fetches a submodule with the submodule's own core.sshCommand", async () => {
    const remotes = makeTempDir("ging-remotes-");
    onTestFinished(() => rmrf(remotes));
    const bareSup = path.join(remotes, "sup.git");
    const bareLib = path.join(remotes, "lib.git");
    const lib = makeRepo();
    onTestFinished(() => rmrf(lib));
    git(["clone", "--bare", lib, bareLib], remotes);
    git(["init", "--bare", "-b", "main", bareSup], remotes);

    const h = setUp(`ssh://git@example.invalid${toRepoPath(bareSup)}`);
    git(["-c", "protocol.file.allow=always", "submodule", "add", bareLib, "lib"], h.repo);
    git(["commit", "-m", "add lib"], h.repo);
    git(["push", bareSup, "main"], h.repo);
    // The superproject's key opens only its own remote; the submodule has its own.
    git(["config", "core.sshCommand", servingSsh("sup.git")], h.repo);
    git(["config", "fetch.recurseSubmodules", "true"], h.repo);
    const sub = path.join(h.repo, "lib");
    git(["remote", "set-url", "origin", `ssh://git@example.invalid${toRepoPath(bareLib)}`], sub);
    git(["config", "core.sshCommand", servingSsh()], sub);
    // Something new on the submodule's remote.
    git(["commit", "--allow-empty", "-m", "new"], lib);
    git(["push", bareLib, "main"], lib);

    await h.tick();

    expect(h.logged).toEqual([]);
    expect(rev(sub, "refs/remotes/origin/main")).toBe(rev(lib, "main"));
    expect(h.asked).toEqual([]);
  }, 40_000);

  it("over HTTP, asks nobody for a password, and logs why it failed", async () => {
    const h = setUp(await passwordServer());

    await h.tick();

    expect(h.asked).toEqual([]);
    expect(h.said()).toEqual([]);
    expect(h.logged).toEqual([expect.stringMatching(/terminal prompts disabled|could not read/i)]);
  }, 40_000);

  it("over HTTP, is asked for a username by the user's own Fetch", async () => {
    const h = setUp(await passwordServer());

    await h.service.fetchCommand();

    expect(h.asked[0]).toMatch(/^input: Username for 'http:\/\/127\.0\.0\.1:\d+'/);
  }, 40_000);
});
