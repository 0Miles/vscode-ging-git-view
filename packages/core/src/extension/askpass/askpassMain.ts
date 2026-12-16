/*---------------------------------------------------------------------------------------------
 *  Based on the askpass-main implementation in the Microsoft Visual Studio Code Git Extension
 *  (https://github.com/microsoft/vscode/blob/main/extensions/git/src/askpass-main.ts), MIT licensed.
 *  Runs as a standalone process invoked by git via GIT_ASKPASS: it relays the
 *  prompt to the extension's IPC server and writes the answer back to git.
 *  The desktop app runs the same `runAskpass` in its main process instead
 *  (ADR-0039); this file is the Node program around it.
 *--------------------------------------------------------------------------------------------*/

import { runAskpass } from "@ging/core/extension/askpass/askpassHelper";

void runAskpass(process.argv.slice(2), process.env).then((code) => process.exit(code));
