import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runSequenceEditor } from "@ging/core/extension/sequenceEditor/sequenceEditorHelper";
import { SequenceEditorManager } from "@ging/core/extension/sequenceEditor/sequenceEditorManager";

import { gitSh } from "@ging/core/tests/gitSh";

// The helper half of GIT_SEQUENCE_EDITOR. `runSequenceEditor` is what the
// desktop app's main process runs in its helper mode, and what
// `sequenceEditorMain` runs as a Node program (ADR-0039); against git, end to
// end, it is driven in rebaseInteractive.test.ts.

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ging-sequence-editor-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Where it says why it failed. */
function lines() {
  const written: string[] = [];
  return { written, stderr: { write: (text: string) => written.push(text) } };
}

describe("runSequenceEditor", () => {
  it("puts the staged todo in place of git's and deletes it, returning 0", () => {
    const todo = path.join(dir, "git-rebase-todo");
    const staged = path.join(dir, "staged");
    fs.writeFileSync(todo, "pick aaa one\npick bbb two\n");
    fs.writeFileSync(staged, "pick bbb two\n");
    const { written, stderr } = lines();
    expect(runSequenceEditor([todo], { GING_REBASE_TODO: staged }, stderr)).toBe(0);
    expect(fs.readFileSync(todo, "utf8")).toBe("pick bbb two\n");
    expect(fs.existsSync(staged)).toBe(false);
    expect(written).toEqual([]);
  });

  it.each([
    ["no todo named", {}],
    ["an empty one", { GING_REBASE_TODO: "" }],
    ["one that is not there", { GING_REBASE_TODO: "gone" }]
  ])("leaves git's todo alone with %s, returning 0", (_, env: NodeJS.ProcessEnv) => {
    const todo = path.join(dir, "git-rebase-todo");
    fs.writeFileSync(todo, "pick aaa one\n");
    const named = env.GING_REBASE_TODO ? { GING_REBASE_TODO: path.join(dir, "gone") } : env;
    expect(runSequenceEditor([todo], named, lines().stderr)).toBe(0);
    expect(fs.readFileSync(todo, "utf8")).toBe("pick aaa one\n");
  });

  it("returns 1 and says why when git names no todo", () => {
    const { written, stderr } = lines();
    expect(runSequenceEditor([], { GING_REBASE_TODO: path.join(dir, "staged") }, stderr)).toBe(1);
    expect(written).toEqual(["No todo path was passed to the sequence editor.\n"]);
  });

  it("returns 1 and says why when the todo cannot be written", () => {
    const staged = path.join(dir, "staged");
    fs.writeFileSync(staged, "pick bbb two\n");
    const { written, stderr } = lines();
    const todo = path.join(dir, "no such folder", "git-rebase-todo");
    expect(runSequenceEditor([todo], { GING_REBASE_TODO: staged }, stderr)).toBe(1);
    expect(written[0]).toBe("Could not apply the prepared rebase todo.\n");
    // Not used: the rebase's caller reports it as never reaching git.
    expect(fs.existsSync(staged)).toBe(true);
  });
});

/** The sh git runs GIT_SEQUENCE_EDITOR's command with. */
const shell = gitSh();

describe("sequenceEditor.sh", () => {
  beforeEach((ctx) => {
    if (shell.missing !== undefined)
      ctx.skip(`no sh to run sequenceEditor.sh with: ${shell.missing}`);
  });

  /** `sh sequenceEditor.sh <todo>` with `env`: what the executable it starts
   *  was given, as the stand-in app at `the app/main.js` writes it. */
  function startedWith(env: NodeJS.ProcessEnv): unknown {
    const script = path.resolve(__dirname, "../../src/extension/sequenceEditor/sequenceEditor.sh");
    const app = path.join(dir, "the app", "main.js");
    const out = path.join(dir, "started.json");
    fs.mkdirSync(path.dirname(app));
    // Run as Node's script: the runtime's switches it was started with, and
    // every argument after it.
    fs.writeFileSync(
      app,
      `require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify({ switches: process.execArgv, args: process.argv.slice(2) }));`
    );
    const merged = Object.fromEntries(
      Object.entries({
        ...process.env,
        GING_SEQUENCE_EDITOR_NODE: process.execPath,
        ...env,
        GING_HELPER_APP: env.GING_HELPER_APP === "app" ? app : env.GING_HELPER_APP,
        GING_SEQUENCE_EDITOR_MAIN: env.GING_SEQUENCE_EDITOR_MAIN ?? app
      }).filter(([, value]) => value !== undefined)
    );
    cp.execFileSync(shell.sh!, [script.split("\\").join("/"), "the todo"], { env: merged });
    return JSON.parse(fs.readFileSync(out, "utf8"));
  }

  // The desktop app's helper start (ADR-0039).
  it("starts the executable with the host's switches and app ahead of the helper's script", () => {
    expect(
      startedWith({
        GING_HELPER_SWITCHES: "--no-warnings --no-deprecation",
        GING_HELPER_APP: "app",
        // A real path: Git for Windows' sh rewrites a POSIX-looking one
        // (`/out/…`) into its own install folder on the way to node.exe.
        GING_SEQUENCE_EDITOR_MAIN: path.join(dir, "out", "sequenceEditorMain.js")
      })
    ).toEqual({
      switches: ["--no-warnings", "--no-deprecation"],
      args: [path.join(dir, "out", "sequenceEditorMain.js"), "the todo"]
    });
  });

  // VS Code started from the desktop app's git (a mergetool) inherits the
  // desktop's GING_HELPER_* in its environment: VS Code's own helper start
  // must not take them up.
  it("starts VS Code's helper as Node alone, whatever GING_HELPER_* it inherited", () => {
    const out = path.join(dir, "vscode out");
    fs.mkdirSync(out);
    const started = path.join(dir, "started.json");
    fs.writeFileSync(
      path.join(out, "sequenceEditorMain.js"),
      `require("fs").writeFileSync(${JSON.stringify(started)}, JSON.stringify({ switches: process.execArgv, args: process.argv.slice(2) }));`
    );
    const manager = new SequenceEditorManager(out);
    try {
      const env = Object.fromEntries(
        Object.entries({
          ...process.env,
          GING_HELPER_SWITCHES: "--no-sandbox",
          GING_HELPER_APP: path.join(dir, "the desktop app"),
          ...manager.getEnv()
        }).filter(([, value]) => value !== undefined)
      );
      const script = path.resolve(
        __dirname,
        "../../src/extension/sequenceEditor/sequenceEditor.sh"
      );
      cp.execFileSync(shell.sh!, [script.split("\\").join("/"), "the todo"], { env });
      expect(JSON.parse(fs.readFileSync(started, "utf8"))).toEqual({
        switches: [],
        args: ["the todo"]
      });
    } finally {
      manager.dispose();
    }
  });

  it("starts the executable with the helper's script alone when the switches and app are empty or unset", () => {
    expect(startedWith({ GING_HELPER_SWITCHES: "", GING_HELPER_APP: "" })).toEqual({
      switches: [],
      args: ["the todo"]
    });
  });
});
