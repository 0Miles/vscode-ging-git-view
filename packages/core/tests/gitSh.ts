import * as cp from "node:child_process";
import * as fs from "node:fs";

/** The sh git runs `GIT_ASKPASS` with (#531), or why there is none: `missing`
 *  names the sh that was looked for and where. */
export type GitSh = { sh: string; missing?: undefined } | { sh?: undefined; missing: string };

/** Git for Windows' own sh, from what `git --exec-path` printed: the exec path
 *  is `<prefix>/<mingw64|mingw32|clangarm64>/libexec/git-core` and the sh git
 *  runs is `<prefix>/bin/sh.exe`. Forward slashes, as git prints the path and
 *  as spawn takes it. */
export function shFromExecPath(printed: string): GitSh {
  const execPath = printed.trim();
  const parts = execPath.split(/[\\/]+/);
  if (parts.at(-1) === "") parts.pop();
  const tail = parts.slice(-2).map((part) => part.toLowerCase());
  if (parts.length < 4 || tail[0] !== "libexec" || tail[1] !== "git-core") {
    return {
      missing:
        `Git for Windows' sh.exe: git's exec path "${execPath}" is not ` +
        "<prefix>/mingw64/libexec/git-core, so there is no <prefix>/bin/sh.exe to look in"
    };
  }
  const sh = [...parts.slice(0, -3), "bin", "sh.exe"].join("/");
  if (!fs.existsSync(sh)) {
    return {
      missing: `Git for Windows' sh.exe: no ${sh} (looked in <prefix>/bin of git's exec path "${execPath}")`
    };
  }
  return { sh };
}

/** The sh to run git's askpass helper with, as git itself would: on Windows
 *  Git for Windows' `bin/sh.exe`, which the default install keeps off `PATH`;
 *  elsewhere the `sh` on `PATH`, as git's own. */
export function gitSh(platform: NodeJS.Platform = process.platform): GitSh {
  if (platform !== "win32") return { sh: "sh" };
  let execPath: string;
  try {
    execPath = cp.execFileSync("git", ["--exec-path"], { stdio: "pipe" }).toString();
  } catch (err) {
    return {
      missing: `Git for Windows' sh.exe: \`git --exec-path\` failed, so there is no exec path to look beside (${
        err instanceof Error ? err.message : String(err)
      })`
    };
  }
  return shFromExecPath(execPath);
}
