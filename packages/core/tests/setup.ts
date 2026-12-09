/**
 * Backend suites shell out to real git, so their results depend on the ambient
 * git configuration of the machine running them.
 *
 * Git for Windows defaults to `core.autocrlf=true`, which rewrites LF to CRLF on
 * checkout — enough to break working-tree assertions like
 * `readFileSync(path.join(repo, "f"), "utf8") === "feature\n"`. Pin the
 * line-ending settings for every git process the tests spawn, including repos
 * created by `git clone`/`git init` that never pass through `makeRepo()`.
 *
 * `GIT_CONFIG_COUNT` + `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` (git >= 2.31) is
 * equivalent to passing `-c key=value`, so it wins over system, global and repo
 * config without any of those files being touched.
 */
const gitConfigOverrides: [string, string][] = [
  ["core.autocrlf", "false"],
  ["core.eol", "lf"]
];

process.env.GIT_CONFIG_COUNT = String(gitConfigOverrides.length);
for (const [i, [key, value]] of gitConfigOverrides.entries()) {
  process.env[`GIT_CONFIG_KEY_${i}`] = key;
  process.env[`GIT_CONFIG_VALUE_${i}`] = value;
}

/**
 * The product's git clients and `spawnGit` give every git child a cleaned
 * environment (`gitChildEnv`): no PAGER, and git's messages in English. Many
 * suites drive a plain `simpleGit(dir)` or `git` directly instead, which
 * inherit this process's environment as it is. Make that environment the one
 * the product's git sees, so a suite's result does not depend on the shell it
 * runs in (#602):
 *
 * - PAGER / GIT_PAGER, set in many shells (macOS's included), make simple-git
 *   refuse every command it is not told to allow them for.
 * - git translates its messages under a translated locale; on macOS a git
 *   built with gettext reads the system's preferred language even with no LANG
 *   at all. Suites match git's English text (`not a git repository`,
 *   `overwritten`, ...), and so does the product, which pins the same two
 *   variables. The suites that check that pin set a translated locale
 *   themselves.
 */
delete process.env.PAGER;
delete process.env.GIT_PAGER;
process.env.LC_MESSAGES = "C";
process.env.LANGUAGE = "C";
