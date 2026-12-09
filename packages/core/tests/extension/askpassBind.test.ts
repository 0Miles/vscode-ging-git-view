import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { AskpassManager } from "@ging/core/extension/askpass/askpassManager";

// The askpass server's bind fails after `listen` has returned: Node reports
// EADDRINUSE or EACCES as an `'error'` event, never as a throw (#532). Until
// then the manager hands out the helper; once it is known, the fallback.
// The nonce is pinned so the test knows where the server's handle goes.

vi.mock("@ging/core/backend/utils/nonce", () => ({ getNonce: () => "pinned" }));

const prompts = { input: async () => undefined, choose: async () => undefined };
const helpers = os.tmpdir();

let manager: AskpassManager | undefined;
afterEach(() => {
  manager?.dispose();
  manager = undefined;
});

/** A folder for the server's handle, set up by `arrange` to refuse the bind.
 *  Under /tmp: macOS's temp folder is long enough that the handle's path
 *  would be cut at 104 characters, and the bind made somewhere else. */
function runtimeDir(arrange: (dir: string, handle: string) => void): string {
  const dir = fs.mkdtempSync("/tmp/ging-bind-");
  onTestFinished(() => {
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  arrange(dir, path.join(dir, "ging-git-view-askpass-pinned.sock"));
  return dir;
}

const unix = process.platform !== "win32";
const root = process.getuid?.() === 0;

describe.skipIf(!unix)("an askpass server whose bind fails", () => {
  it.each([
    {
      code: "EADDRINUSE",
      // A file already at the handle's path, someone else's.
      arrange: (_dir: string, handle: string) => fs.writeFileSync(handle, "")
    },
    ...(root
      ? []
      : [
          {
            code: "EACCES",
            arrange: (dir: string) => fs.chmodSync(dir, 0o500)
          }
        ])
  ])("hands out the helper until $code is known, then the fallback", async ({ code, arrange }) => {
    const dir = runtimeDir(arrange);
    const logged: string[] = [];
    manager = new AskpassManager(prompts, helpers, {
      env: { XDG_RUNTIME_DIR: dir },
      logger: { log: (line) => logged.push(line) }
    });

    // Before the bind's outcome: the helper, ssh's prompts included.
    const early = manager.getEnv();
    expect(early.GIT_ASKPASS).toBe(path.join(helpers, "askpass.sh"));
    expect(early.SSH_ASKPASS).toBe(path.join(helpers, "askpass.sh"));
    expect(early.SSH_ASKPASS_REQUIRE).toBe("force");

    await expect.poll(() => logged).toEqual([expect.stringContaining(code)]);

    const fallback = { GIT_ASKPASS: path.join(helpers, "askpass-empty.sh") };
    expect(manager.getEnv()).toEqual(fallback);
    expect(manager.route(prompts).env).toEqual(fallback);
  });

  it("leaves a file at the handle's path that it never bound in place", async () => {
    let handle = "";
    const dir = runtimeDir((_dir, at) => {
      handle = at;
      fs.writeFileSync(at, "");
    });
    const logged: string[] = [];
    manager = new AskpassManager(prompts, helpers, {
      env: { XDG_RUNTIME_DIR: dir },
      logger: { log: (line) => logged.push(line) }
    });
    await expect.poll(() => logged).toHaveLength(1);
    manager.dispose();
    expect(fs.existsSync(handle)).toBe(true);
  });

  it("keeps handing out the helper once the bind has succeeded", async () => {
    const dir = runtimeDir(() => {});
    manager = new AskpassManager(prompts, helpers, { env: { XDG_RUNTIME_DIR: dir } });
    const handle = path.join(dir, "ging-git-view-askpass-pinned.sock");
    await expect.poll(() => fs.existsSync(handle)).toBe(true);
    expect(manager.getEnv().SSH_ASKPASS).toBe(path.join(helpers, "askpass.sh"));
    expect(manager.getEnv().NEO_GIT_GRAPH_ASKPASS_HANDLE).toBe(handle);
    manager.dispose();
    manager = undefined;
    expect(fs.existsSync(handle)).toBe(false);
  });
});

// `ready` settles once the bind has an outcome, and never rejects: whoever
// hands `getEnv()` to git waits for it, so the fallback reaches git too (#571).
describe.skipIf(!unix)("an askpass manager's ready", () => {
  const fallback = { GIT_ASKPASS: path.join(helpers, "askpass-empty.sh") };

  it("settles with only the no-op helper once another server holds the handle's path", async () => {
    const dir = runtimeDir(() => {});
    const handle = path.join(dir, "ging-git-view-askpass-pinned.sock");
    const other = net.createServer();
    await new Promise<void>((resolve) => other.listen(handle, resolve));
    onTestFinished(() => new Promise<void>((resolve) => other.close(() => resolve())));

    manager = new AskpassManager(prompts, helpers, { env: { XDG_RUNTIME_DIR: dir } });
    await expect(manager.ready).resolves.toBeUndefined();
    expect(manager.getEnv()).toEqual(fallback);
  });

  it.each([
    { code: "EADDRINUSE", arrange: (_dir: string, handle: string) => fs.writeFileSync(handle, "") },
    ...(root ? [] : [{ code: "EACCES", arrange: (dir: string) => fs.chmodSync(dir, 0o500) }])
  ])("settles with only the no-op helper once $code is known", async ({ code, arrange }) => {
    const dir = runtimeDir(arrange);
    const logged: string[] = [];
    manager = new AskpassManager(prompts, helpers, {
      env: { XDG_RUNTIME_DIR: dir },
      logger: { log: (line) => logged.push(line) }
    });
    await expect(manager.ready).resolves.toBeUndefined();
    expect(logged).toEqual([expect.stringContaining(code)]);
    expect(manager.getEnv()).toEqual(fallback);
  });

  it("settles with the handle once the bind has succeeded", async () => {
    const dir = runtimeDir(() => {});
    manager = new AskpassManager(prompts, helpers, { env: { XDG_RUNTIME_DIR: dir } });
    await expect(manager.ready).resolves.toBeUndefined();
    const env = manager.getEnv();
    expect(env.GIT_ASKPASS).toBe(path.join(helpers, "askpass.sh"));
    expect(env.NEO_GIT_GRAPH_ASKPASS_HANDLE).toBe(
      path.join(dir, "ging-git-view-askpass-pinned.sock")
    );
  });
});
