/*---------------------------------------------------------------------------------------------
 *  Based on the askpass-main implementation in the Microsoft Visual Studio Code Git Extension
 *  (https://github.com/microsoft/vscode/blob/main/extensions/git/src/askpass-main.ts), MIT licensed.
 *  What git's GIT_ASKPASS helper does: it relays the prompt to the host's IPC
 *  server and writes the answer where `askpass.sh` reads it for git. Run as a
 *  Node program of its own (`askpassMain`, VS Code) or inside the desktop
 *  app's main process (its helper mode, ADR-0039).
 *--------------------------------------------------------------------------------------------*/

import * as fs from "node:fs";
import * as http from "node:http";

/** Where the helper says why it gave up. */
export type HelperOutput = { write(text: string): unknown };

/** What git's prompt is about: the text between its first and last single
 *  quote (`Username for '<url>': `), or "" when it has no such pair. */
function hostOf(prompt: string): string {
  const first = prompt.indexOf("'");
  const last = prompt.lastIndexOf("'");
  return last > first && first !== -1 ? prompt.substring(first + 1, last) : "";
}

/**
 * Ask the host what to answer git's prompt `args` with, and write the answer
 * to the file `askpass.sh` prints to git. Resolves to the exit code: 0 with
 * an answer written; 1 without one, after a line on `stderr` saying why,
 * which `askpass.sh` passes on so the asker fails closed (#529): ssh takes a
 * failed helper as a no, git's credential prompt fails rather than trying an
 * empty answer. The line is the record of each such no.
 */
export function runAskpass(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  stderr: HelperOutput = process.stderr
): Promise<number> {
  return new Promise((resolve) => {
    /** Settles once: the first outcome is the one. */
    let settled = false;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    const fatal = (reason: string) => {
      if (settled) return;
      stderr.write("GING askpass: no answer, " + reason.replace(/\s+/g, " ") + "\n");
      done(1);
    };

    const socketPath = env["NEO_GIT_GRAPH_ASKPASS_HANDLE"];
    const output = env["NEO_GIT_GRAPH_ASKPASS_PIPE"];
    if (!socketPath) return fatal("run without GING's handle");
    if (!output) return fatal("run without an answer file");

    const req = http.request({ socketPath, path: "/", method: "POST" }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return fatal("GING failed to answer (status " + res.statusCode + ")");
      }

      let resData = "";
      res.setEncoding("utf8");
      res.on("error", () => fatal("GING stopped while answering"));
      res.on("data", (d) => (resData += d));
      res.on("end", () => {
        try {
          const response = JSON.parse(resData);
          fs.writeFileSync(output, response + "\n");
        } catch {
          return fatal("GING's answer could not be read");
        }
        done(0);
      });
    });

    // Nothing listening on the handle: GING, and its server with it, has exited.
    req.on("error", (err: NodeJS.ErrnoException) =>
      fatal("GING is not running (" + (err.code ?? err.message) + ")")
    );
    // git hands its prompt over as one argument (askpass.sh passes it on with
    // "$@"); should it ever come in several, they are joined back with spaces.
    // The token, when git was run with one, says whose prompt this is. ssh's
    // SSH_ASKPASS_PROMPT, when it set one, says what kind it is: `none` is a
    // notice whose answer ssh never reads (#532).
    const request = args.join(" ");
    req.write(
      JSON.stringify({
        request,
        host: hostOf(request),
        token: env["NEO_GIT_GRAPH_ASKPASS_TOKEN"],
        sshAskpassPrompt: env["SSH_ASKPASS_PROMPT"]
      })
    );
    req.end();
  });
}
