import type { SimpleGit } from "simple-git";

import {
  type IdentityKey,
  OWN_SCOPES,
  readIdentityConfig
} from "@ging/core/backend/queries/repoIdentity";
import type { CommitIdentities } from "@ging/shared/backend/types";

/**
 * Override who commits in the repository, in its own config alone. An empty
 * value is taken out of it, so that the global one is in force again.
 *
 * The author goes into `user.*`, the setting every git and every other tool
 * reads, and the committer follows it there. `author.*` is written only where
 * the global config sets it, which `user.*` would not override.
 */
export async function setRepoIdentity(git: SimpleGit, identity: CommitIdentities): Promise<void> {
  const config = await readIdentityConfig(git);
  const wanted = (["name", "email"] as const).flatMap((field): [IdentityKey, string][] => {
    const author = identity.author[field].trim();
    return [
      [`user.${field}`, author],
      [`author.${field}`, config.inherited(`author.${field}`) === "" ? "" : author],
      [`committer.${field}`, identity.committer[field].trim()]
    ];
  });
  const writes = wanted.flatMap(([key, value]) => {
    const setIn = OWN_SCOPES.filter((scope) => config.own(scope, key) !== undefined);
    if (value === "") return setIn.map((scope) => [`--${scope}`, "--unset-all", key]);
    // Where it is in force now, or a worktree's own would go on overriding it.
    const scope = setIn[0] ?? "local";
    return config.own(scope, key) === value ? [] : [[`--${scope}`, "--replace-all", key, value]];
  });
  for (const args of writes) {
    // eslint-disable-next-line no-await-in-loop -- in turn: each takes the config's lock
    await git.raw(["config", ...args]);
  }
}
