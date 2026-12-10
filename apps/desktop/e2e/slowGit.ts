import { accessSync, constants, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * `GING_E2E_SLOW_GIT_MS=<ms>`: the app's git starts its graph's `git log`
 * (the one with `--max-count`), a fetch and a clone that much later, each
 * time. With it past Playwright's 5 s default and under the named budgets
 * (`FIRST_GRAPH_BUDGET_MS`, `GIT_PROMPT_BUDGET_MS`, tabPages.ts), a wait for
 * git's first result left on the default fails and one on its budget does not
 * (#633) — the loaded machine of #490, on any machine. Only the app's git:
 * the test's own (the fixtures') runs at its speed. POSIX only: the stand-in is
 * a shell script.
 */
export function slowGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const delay = process.env.GING_E2E_SLOW_GIT_MS;
  if (delay === undefined || delay === "") return env;
  const ms = Number(delay);
  if (!Number.isInteger(ms) || ms <= 0) {
    throw new Error(`GING_E2E_SLOW_GIT_MS is not a whole number of ms: ${delay}`);
  }
  if (process.platform === "win32") {
    throw new Error("GING_E2E_SLOW_GIT_MS: the slow git stand-in is a shell script, POSIX only");
  }
  const dir = path.join(os.tmpdir(), `ging-e2e-slow-git-${process.pid}-${ms}`);
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const searched = (env[pathKey] ?? "").split(path.delimiter).filter((entry) => entry !== dir);
  const git = realGit(searched);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "git"),
    [
      "#!/bin/sh",
      'case " $* " in',
      `  *" log "*--max-count=*|*" fetch "*|*" clone "*) sleep ${ms / 1000} ;;`,
      "esac",
      `exec '${git}' "$@"`,
      ""
    ].join("\n"),
    { mode: 0o755 }
  );
  return { ...env, [pathKey]: [dir, ...searched].join(path.delimiter) };
}

/** The first `git` on `searched` that can be run. */
function realGit(searched: string[]): string {
  for (const dir of searched) {
    const candidate = path.join(dir, "git");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  throw new Error("GING_E2E_SLOW_GIT_MS: no git on PATH to stand in for");
}
