import * as net from "node:net";
import * as os from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { getIPCHandlePath, maxSocketPathBytes } from "@ging/core/extension/askpass/askpassManager";

// Where the askpass server listens. A Unix socket's path has to fit in
// `sun_path` (104 bytes on macOS, 108 on Linux, the NUL included), or
// `listen` fails with EINVAL and git and ssh ask on their own (#556).

const nonce = "A".repeat(32);
/** macOS's own temp folder, as `os.tmpdir()` gives it. */
const macTmpdir = "/var/folders/kz/__p0p2851r3_fs8g_0bw_yp40000gn/T";

describe("the askpass server's handle", () => {
  it("fits in sun_path in macOS's own temp folder", () => {
    const handle = getIPCHandlePath(nonce, {}, "darwin", macTmpdir);
    expect(handle.startsWith(macTmpdir + "/")).toBe(true);
    expect(Buffer.byteLength(handle)).toBeLessThanOrEqual(maxSocketPathBytes("darwin"));
  });

  it("goes in XDG_RUNTIME_DIR when it is set", () => {
    expect(getIPCHandlePath(nonce, { XDG_RUNTIME_DIR: "/run/user/1000" }, "linux", "/tmp")).toBe(
      "/run/user/1000/ging-askpass-AAAAAAAAAAAAAAAA.sock"
    );
  });

  it.each([
    { platform: "darwin" as const, length: 103 },
    { platform: "linux" as const, length: 107 }
  ])("passes over a folder too long for $platform's sun_path", ({ platform, length }) => {
    const name = "/ging-askpass-AAAAAAAAAAAAAAAA.sock";
    const fits = "/" + "f".repeat(length - name.length - 1);
    const tooLong = fits + "x";
    expect(getIPCHandlePath(nonce, { XDG_RUNTIME_DIR: fits }, platform, "/t")).toBe(fits + name);
    expect(getIPCHandlePath(nonce, { XDG_RUNTIME_DIR: tooLong }, platform, "/t")).toBe("/t" + name);
    expect(getIPCHandlePath(nonce, {}, platform, tooLong)).toBe("/tmp" + name);
  });

  it("counts bytes, not characters", () => {
    const name = "/ging-askpass-AAAAAAAAAAAAAAAA.sock";
    // Fits in 103 characters, not in 103 bytes.
    const dir = "/" + "é".repeat(103 - name.length - 1);
    expect(getIPCHandlePath(nonce, {}, "darwin", dir)).toBe("/tmp" + name);
  });

  it("is a named pipe on Windows, whatever XDG_RUNTIME_DIR says", () => {
    expect(getIPCHandlePath(nonce, { XDG_RUNTIME_DIR: "/run/user/1000" }, "win32", "C:\\T")).toBe(
      "\\\\.\\pipe\\ging-git-view-askpass-" + nonce + "-sock"
    );
  });
});

describe.skipIf(process.platform === "win32")("a server on this machine's handle", () => {
  let server: net.Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  // With XDG_RUNTIME_DIR unset, as it is on macOS: the temp folder.
  it("listens in the temp folder", async () => {
    const handle = getIPCHandlePath(nonce.slice(0, 8) + process.pid, {});
    server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(handle, resolve);
    });
    expect(handle.startsWith(os.tmpdir())).toBe(true);
  });
});
