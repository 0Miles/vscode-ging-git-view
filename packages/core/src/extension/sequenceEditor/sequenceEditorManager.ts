import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { getNonce } from "@ging/core/backend/utils/nonce";
import { shellCommandPath } from "@ging/core/backend/utils/shellPath";
import {
  type HelperLaunch,
  type HelperLaunchEnvironment,
  helperLaunchEnv,
  RUN_AS_NODE
} from "@ging/core/extension/helperLaunch";

/**
 * Lets the extension hand `git rebase -i` a todo of its own making.
 *
 * The environment is fixed for the whole session — simple-git sets a client's
 * environment once, not per command — so which rebase gets a prepared todo is
 * decided by a file, not by a variable. `stage` writes it, the helper consumes
 * and deletes it, and `wasApplied` reports whether that happened. A rebase
 * whose todo never reached git would otherwise keep every commit and look like
 * a success, which is the one outcome a "drop these commits" dialog must never
 * quietly produce.
 */
export interface SequenceEditorEnvironment extends HelperLaunchEnvironment {
  [key: string]: string | undefined;
  GIT_SEQUENCE_EDITOR: string;
  GING_SEQUENCE_EDITOR_NODE?: string;
  GING_SEQUENCE_EDITOR_MAIN?: string;
  GING_REBASE_TODO?: string;
}

export class SequenceEditorManager {
  private readonly todoPath: string;

  constructor(
    /** The folder the helper script and `sequenceEditorMain.js` are shipped in. */
    private readonly helperDir: string,
    /** How the helper starts this host's executable; as Node
     *  (`ELECTRON_RUN_AS_NODE`) when not given. */
    private readonly launch: HelperLaunch = RUN_AS_NODE
  ) {
    this.todoPath = path.join(os.tmpdir(), `ging-rebase-todo-${getNonce()}`);
    fs.chmod(path.join(this.helperDir, "sequenceEditor.sh"), "755", () => {});
  }

  public dispose() {
    this.discard();
  }

  public getEnv(): SequenceEditorEnvironment {
    return {
      ...helperLaunchEnv(this.launch),
      // A command string for the shell, not a path git will exec — see
      // shellCommandPath.
      GIT_SEQUENCE_EDITOR: shellCommandPath(path.join(this.helperDir, "sequenceEditor.sh")),
      GING_SEQUENCE_EDITOR_NODE: process.execPath,
      GING_SEQUENCE_EDITOR_MAIN: path.join(this.helperDir, "sequenceEditorMain.js"),
      GING_REBASE_TODO: this.todoPath
    };
  }

  /** Stage the todo the next interactive rebase should run with. */
  public stage(todo: string): void {
    fs.writeFileSync(this.todoPath, todo, "utf8");
  }

  /** Whether the staged todo reached git — the helper deletes it on use. */
  public wasApplied(): boolean {
    return !fs.existsSync(this.todoPath);
  }

  /** Drop a staged todo that was never used, so it cannot leak into the next
   *  interactive rebase the user starts from anywhere. */
  public discard(): void {
    try {
      fs.unlinkSync(this.todoPath);
    } catch {
      // Already consumed or never written — either way there is nothing staged.
    }
  }
}
