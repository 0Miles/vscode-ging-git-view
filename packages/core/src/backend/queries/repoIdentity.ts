import type { SimpleGit } from "simple-git";

import type { CommitIdentities, RepoIdentity } from "@ging/shared/backend/types";

/** The scopes of the repository's own config, the one git reads last first:
 *  a linked worktree can have a config of its own
 *  (`extensions.worktreeConfig`). */
export const OWN_SCOPES = ["worktree", "local"] as const;

/** A setting that names who commits: `user.name`, `committer.email`, … */
export type IdentityKey = `${"user" | "author" | "committer"}.${"name" | "email"}`;

/** Every identity setting there is, by the scope git reports it under. */
export type IdentityConfig = {
  /** Its value in `scope`; undefined when it is not set there. */
  own: (scope: (typeof OWN_SCOPES)[number], key: IdentityKey) => string | undefined;
  /** Its value outside the repository's own config; "" when not set. */
  inherited: (key: IdentityKey) => string;
};

export async function readIdentityConfig(git: SimpleGit): Promise<IdentityConfig> {
  // Prints nothing when none is set. Needs git 2.26, for --show-scope.
  const listed = await git.raw([
    "config",
    "--show-scope",
    "-z",
    "--get-regexp",
    "^(user|author|committer)\\.(name|email)$"
  ]);
  const own = new Map<string, string>();
  const inherited = new Map<string, string>();
  // `<scope>`, NUL, `<key>\n<value>`, NUL — in the order git reads them, so
  // the last of a key's is the one that counts.
  const fields = listed.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i];
    const [key, ...value] = fields[i + 1].split("\n");
    if ((OWN_SCOPES as readonly string[]).includes(scope)) {
      own.set(`${scope} ${key}`, value.join("\n"));
    } else {
      inherited.set(key, value.join("\n"));
    }
  }
  return {
    own: (scope, key) => own.get(`${scope} ${key}`),
    inherited: (key) => inherited.get(key) ?? ""
  };
}

/**
 * Who git records in the repository's new commits. git takes `author.*` and
 * `committer.*` over `user.*`, whichever config each is in, so a `user.name`
 * of the repository's own overrides nothing under a global `author.name`.
 */
export async function repoIdentity(git: SimpleGit): Promise<RepoIdentity> {
  const config = await readIdentityConfig(git);
  const ownValue = (key: IdentityKey) =>
    OWN_SCOPES.map((scope) => config.own(scope, key)).find((value) => value !== undefined) ?? "";
  const authorOf = (field: "name" | "email") =>
    ownValue(`author.${field}`) ||
    (config.inherited(`author.${field}`) === "" ? ownValue(`user.${field}`) : "");
  const inheritedOf = (who: keyof CommitIdentities, field: "name" | "email") =>
    config.inherited(`${who}.${field}`) || config.inherited(`user.${field}`);
  return {
    own: {
      author: { name: authorOf("name"), email: authorOf("email") },
      committer: { name: ownValue("committer.name"), email: ownValue("committer.email") }
    },
    inherited: {
      author: { name: inheritedOf("author", "name"), email: inheritedOf("author", "email") },
      committer: {
        name: inheritedOf("committer", "name"),
        email: inheritedOf("committer", "email")
      }
    },
    committerFollowsAuthor: {
      name: config.inherited("committer.name") === "",
      email: config.inherited("committer.email") === ""
    }
  };
}
