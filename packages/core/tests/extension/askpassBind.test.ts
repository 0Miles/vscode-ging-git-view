import * as fs from "node:fs";
import type * as http from "node:http";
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

  // #597: the user's own askpass is forced too, so that ssh never asks on a
  // tty, even when GING's own server is gone.
  it("falls back with the user's own SSH_ASKPASS forced, when there is one", async () => {
    const dir = runtimeDir((_dir, handle) => fs.writeFileSync(handle, ""));
    const logged: string[] = [];
    manager = new AskpassManager(prompts, helpers, {
      env: { XDG_RUNTIME_DIR: dir, SSH_ASKPASS: "/usr/bin/ksshaskpass", DISPLAY: ":0" },
      logger: { log: (line) => logged.push(line) }
    });
    await expect.poll(() => logged).toHaveLength(1);

    expect(manager.getEnv()).toEqual({
      GIT_ASKPASS: path.join(helpers, "askpass-empty.sh"),
      SSH_ASKPASS: "/usr/bin/ksshaskpass",
      SSH_ASKPASS_REQUIRE: "force"
    });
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

  // An 'error' the server emits once its bind has succeeded is not a bind
  // that failed: nothing for the manager to fall back from. Node raises none
  // such on its own that a test can bring about, so the test emits one.
  it("keeps handing out the helper after an error once the bind has succeeded", async () => {
    const dir = runtimeDir(() => {});
    const logged: string[] = [];
    manager = new AskpassManager(prompts, helpers, {
      env: { XDG_RUNTIME_DIR: dir },
      logger: { log: (line) => logged.push(line) }
    });
    const handle = path.join(dir, "ging-git-view-askpass-pinned.sock");
    await expect.poll(() => fs.existsSync(handle)).toBe(true);
    // The bind's callback runs on the tick after the handle is made.
    await new Promise((resolve) => setImmediate(resolve));
    const server = (manager as unknown as { server: http.Server }).server;

    server.emit("error", Object.assign(new Error("late"), { code: "ECONNRESET" }));

    expect(logged).toEqual([]);
    expect(manager.getEnv().SSH_ASKPASS).toBe(path.join(helpers, "askpass.sh"));
    expect(manager.getEnv().NEO_GIT_GRAPH_ASKPASS_HANDLE).toBe(handle);
  });
});
