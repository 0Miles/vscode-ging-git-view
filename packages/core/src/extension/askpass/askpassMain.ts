/*---------------------------------------------------------------------------------------------
 *  Based on the askpass-main implementation in the Microsoft Visual Studio Code Git Extension
 *  (https://github.com/microsoft/vscode/blob/main/extensions/git/src/askpass-main.ts), MIT licensed.
 *  Runs as a standalone process invoked by git via GIT_ASKPASS: it relays the
 *  prompt to the extension's IPC server and writes the answer back to git.
 *--------------------------------------------------------------------------------------------*/

import * as fs from "node:fs";
import * as http from "node:http";

/** Gives up without an answer: one line on stderr saying why, then exit 1,
 *  which `askpass.sh` passes on so the asker fails closed (#529): ssh takes a
 *  failed helper as a no, git's credential prompt fails rather than trying an
 *  empty answer. The line is the record of each such no. */
function fatal(reason: string): void {
  process.stderr.write("GING askpass: no answer, " + reason.replace(/\s+/g, " ") + "\n");
  process.exit(1);
}

/** What git's prompt is about: the text between its first and last single
 *  quote (`Username for '<url>': `), or "" when it has no such pair. */
function hostOf(prompt: string): string {
  const first = prompt.indexOf("'");
  const last = prompt.lastIndexOf("'");
  return last > first && first !== -1 ? prompt.substring(first + 1, last) : "";
}

function main(argv: string[]): void {
  if (!process.env["NEO_GIT_GRAPH_ASKPASS_HANDLE"]) return fatal("run without GING's handle");
  if (!process.env["NEO_GIT_GRAPH_ASKPASS_PIPE"]) return fatal("run without an answer file");

  const output = process.env["NEO_GIT_GRAPH_ASKPASS_PIPE"]!;
  const socketPath = process.env["NEO_GIT_GRAPH_ASKPASS_HANDLE"]!;

  const req = http.request({ socketPath, path: "/", method: "POST" }, (res) => {
    if (res.statusCode !== 200) {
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
      setTimeout(() => process.exit(0), 0);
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
  const request = argv.slice(2).join(" ");
  req.write(
    JSON.stringify({
      request,
      host: hostOf(request),
      token: process.env["NEO_GIT_GRAPH_ASKPASS_TOKEN"],
      sshAskpassPrompt: process.env["SSH_ASKPASS_PROMPT"]
    })
  );
  req.end();
}

main(process.argv);
