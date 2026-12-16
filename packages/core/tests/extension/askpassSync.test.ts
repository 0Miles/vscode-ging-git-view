import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  type AskpassExchange,
  parseReply,
  runAskpassSync,
  windowsPipeExchange
} from "@ging/core/extension/askpass/askpassHelper";

// The askpass with nothing left in flight (ADR-0039): what the desktop app's
// helper mode runs on Windows, where the app has to exit before Chromium
// starts up. It asks GING over the named pipe with blocking reads.

const PROMPT = "Username for 'https://example.com': ";

/** Where each test's answer file goes. */
let dir: string | null = null;
function answerFile(): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ging-askpass-sync-"));
  return path.join(dir, "answer");
}
afterEach(() => {
  if (dir !== null) fs.rmSync(dir, { recursive: true, force: true });
  dir = null;
});

/** What a helper writes to stderr. */
function stderrSink() {
  const lines: string[] = [];
  return { lines, write: (text: string) => lines.push(text) };
}

describe("parseReply", () => {
  it("reads the status and the body of a reply read to its end", () => {
    const reply = Buffer.from(
      'HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\n"alice"'
    );
    expect(parseReply(reply)).toEqual({ status: 200, body: '"alice"' });
  });

  it("reads an error status with no body", () => {
    expect(parseReply(Buffer.from("HTTP/1.1 500 Internal Server Error\r\n\r\n"))).toEqual({
      status: 500,
      body: ""
    });
  });

  it("throws on what is no HTTP reply", () => {
    expect(() => parseReply(Buffer.from(""))).toThrow(/no HTTP reply/);
  });
});

describe("runAskpassSync", () => {
  it("writes GING's answer to the answer file and exits 0, having posted git's prompt", () => {
    const output = answerFile();
    const posted: Array<{ handle: string; body: unknown }> = [];
    const exchange: AskpassExchange = (handle, body) => {
      posted.push({ handle, body: JSON.parse(body) });
      return { status: 200, body: JSON.stringify("alice") };
    };
    const code = runAskpassSync(
      [PROMPT],
      {
        NEO_GIT_GRAPH_ASKPASS_HANDLE: "\\\\.\\pipe\\ging-test",
        NEO_GIT_GRAPH_ASKPASS_PIPE: output,
        NEO_GIT_GRAPH_ASKPASS_TOKEN: "t0k"
      },
      stderrSink(),
      exchange
    );
    expect(code).toBe(0);
    expect(fs.readFileSync(output, "utf8")).toBe("alice\n");
    expect(posted).toEqual([
      {
        handle: "\\\\.\\pipe\\ging-test",
        body: { request: PROMPT, host: "https://example.com", token: "t0k" }
      }
    ]);
  });

  it("answers nothing, says why and exits 1 when GING is not running", () => {
    const output = answerFile();
    const stderr = stderrSink();
    const code = runAskpassSync(
      [PROMPT],
      { NEO_GIT_GRAPH_ASKPASS_HANDLE: "\\\\.\\pipe\\gone", NEO_GIT_GRAPH_ASKPASS_PIPE: output },
      stderr,
      () => {
        throw Object.assign(new Error("no pipe"), { code: "ENOENT" });
      }
    );
    expect(code).toBe(1);
    expect(stderr.lines).toEqual(["GING askpass: no answer, GING is not running (ENOENT)\n"]);
    expect(fs.existsSync(output)).toBe(false);
  });

  it("answers nothing, says why and exits 1 when GING fails to answer", () => {
    const stderr = stderrSink();
    const code = runAskpassSync(
      [PROMPT],
      { NEO_GIT_GRAPH_ASKPASS_HANDLE: "h", NEO_GIT_GRAPH_ASKPASS_PIPE: answerFile() },
      stderr,
      () => ({ status: 500, body: "" })
    );
    expect(code).toBe(1);
    expect(stderr.lines).toEqual(["GING askpass: no answer, GING failed to answer (status 500)\n"]);
  });

  it("answers nothing, says why and exits 1 when GING's answer is no JSON", () => {
    const stderr = stderrSink();
    const code = runAskpassSync(
      [PROMPT],
      { NEO_GIT_GRAPH_ASKPASS_HANDLE: "h", NEO_GIT_GRAPH_ASKPASS_PIPE: answerFile() },
      stderr,
      () => ({ status: 200, body: "alice" })
    );
    expect(code).toBe(1);
    expect(stderr.lines).toEqual(["GING askpass: no answer, GING's answer could not be read\n"]);
  });

  it("asks nobody and exits 1 without GING's handle", () => {
    const stderr = stderrSink();
    let asked = false;
    const code = runAskpassSync([PROMPT], {}, stderr, () => {
      asked = true;
      return { status: 200, body: '""' };
    });
    expect(code).toBe(1);
    expect(asked).toBe(false);
    expect(stderr.lines).toEqual(["GING askpass: no answer, run without GING's handle\n"]);
  });
});

/** A Node HTTP server on a named pipe in a process of its own (a blocking
 *  exchange from this process would stall a server in it), answering a
 *  username prompt with "alice", anything else with a 500. */
function pipeServer(handle: string): Promise<cp.ChildProcess> {
  const script = `
    const http = require("node:http");
    const server = http.createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const { request } = JSON.parse(body);
        if (!request.startsWith("Username")) { res.writeHead(500); res.end(); return; }
        res.writeHead(200);
        res.end(JSON.stringify("alice"));
      });
    });
    server.listen(process.argv[1], () => process.stdout.write("listening\\n"));
  `;
  const child = cp.spawn(process.execPath, ["-e", script, handle], {
    stdio: ["ignore", "pipe", "inherit"]
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`server exited ${code}`)));
    child.stdout!.once("data", () => resolve(child));
  });
}

describe.skipIf(process.platform !== "win32")("windowsPipeExchange", () => {
  it("posts to GING's server over its named pipe and reads its reply", async () => {
    const handle = `\\\\.\\pipe\\ging-askpass-sync-${Math.random().toString(36).slice(2)}`;
    const server = await pipeServer(handle);
    try {
      const output = answerFile();
      const env = { NEO_GIT_GRAPH_ASKPASS_HANDLE: handle, NEO_GIT_GRAPH_ASKPASS_PIPE: output };
      expect(runAskpassSync([PROMPT], env, stderrSink())).toBe(0);
      expect(fs.readFileSync(output, "utf8")).toBe("alice\n");
      expect(windowsPipeExchange(handle, JSON.stringify({ request: "Password: " }))).toEqual({
        status: 500,
        body: ""
      });
    } finally {
      server.kill();
    }
  });

  it("throws ENOENT when nothing serves the pipe", () => {
    const gone = `\\\\.\\pipe\\ging-askpass-sync-gone-${Math.random().toString(36).slice(2)}`;
    expect(() => windowsPipeExchange(gone, "{}")).toThrow(
      expect.objectContaining({ code: "ENOENT" })
    );
  });
});
