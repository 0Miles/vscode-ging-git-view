import { describe, expect, it } from "vitest";

import {
  formatGitError,
  isRemoteUpdatedSinceCheckoutError,
  isStaleLeaseInfoError,
  isWorktreeRemovedMeanwhileError,
  LabelledGitErrors
} from "@ging/core/backend/utils/gitError";

describe("LabelledGitErrors", () => {
  const nonFastForward = new Error(
    [
      "To /srv/origin.git",
      " ! [rejected]        main -> main (non-fast-forward)",
      "error: failed to push some refs to '/srv/origin.git'"
    ].join("\n")
  );
  const updatedSinceCheckout = new Error(
    [
      "To /srv/backup.git",
      " ! [rejected]        main -> main (remote ref updated since checkout)",
      "error: failed to push some refs to '/srv/backup.git'"
    ].join("\n")
  );
  const errors = new LabelledGitErrors([
    { label: "origin", error: nonFastForward },
    { label: "backup", error: updatedSinceCheckout }
  ]);

  it("formats one line per failure, each under its label", () => {
    expect(formatGitError(errors)).toBe(
      [
        "origin: [rejected]        main -> main (non-fast-forward)",
        "backup: [rejected]        main -> main (remote ref updated since checkout)"
      ].join("\n")
    );
  });

  it("lets the classifiers see every failure, not only the first", () => {
    expect(isRemoteUpdatedSinceCheckoutError(errors)).toBe(true);
  });
});

describe("formatGitError", () => {
  it("surfaces remote-provided reasons and strips the 'remote:' prefix", () => {
    const raw = [
      "remote: ====================",
      "remote: Pushing to a protected branch is not allowed.",
      "To github.com:acme/repo.git",
      "! [remote rejected] main -> main (protected branch hook declined)",
      "error: failed to push some refs to 'github.com:acme/repo.git'"
    ].join("\n");
    expect(formatGitError(new Error(raw))).toBe("Pushing to a protected branch is not allowed.");
  });

  it("falls back to the rejection reason when there is no remote message", () => {
    const raw = [
      "To github.com:acme/repo.git",
      " ! [rejected]        main -> main (non-fast-forward)",
      "error: failed to push some refs to 'github.com:acme/repo.git'",
      "hint: Updates were rejected because the tip of your current branch is behind"
    ].join("\n");
    expect(formatGitError(new Error(raw))).toBe(
      "[rejected]        main -> main (non-fast-forward)"
    );
  });

  it("strips the 'fatal:'/'error:' prefix from git's primary line", () => {
    expect(formatGitError(new Error("fatal: couldn't find remote ref nope"))).toBe(
      "couldn't find remote ref nope"
    );
  });

  // ssh says why before git's catch-all (#470).
  it("keeps ssh's own reason in front of git's 'Could not read from remote repository.'", () => {
    const fatal =
      "fatal: Could not read from remote repository.\n\n" +
      "Please make sure you have the correct access rights\nand the repository exists.";
    expect(
      formatGitError(
        new Error(`Cloning into 'project'...\nHost key verification failed.\r\n${fatal}`)
      )
    ).toBe("Host key verification failed. Could not read from remote repository.");
    expect(
      formatGitError(new Error(`git@github.com: Permission denied (publickey).\n${fatal}`))
    ).toBe("git@github.com: Permission denied (publickey). Could not read from remote repository.");
    expect(formatGitError(new Error(fatal))).toBe("Could not read from remote repository.");
  });

  // `fetch --all` puts its own progress before a remote's fatal line (#533):
  // that is not ssh's reason and must not be shown as one.
  describe("ignores git's own progress in front of 'Could not read from remote repository.'", () => {
    const fatal =
      "fatal: Could not read from remote repository.\n\n" +
      "Please make sure you have the correct access rights\nand the repository exists.\n" +
      "error: could not fetch backup";
    it.each([
      ["a 'Fetching <remote>' line", "Fetching backup"],
      ["a new-branch ref update", " * [new branch]      feature    -> origin/feature"],
      ["a fast-forward ref update", "   abc1234..def5678  main       -> origin/main"],
      ["a forced ref update", " + abc1234...def5678 topic      -> origin/topic  (forced update)"],
      ["a 'From <url>' line", "From github.com:acme/repo"]
    ])("%s", (_name, before) => {
      const raw = `Fetching origin\nFrom github.com:acme/repo\n${before}\n${fatal}`;
      expect(formatGitError(new Error(raw))).toBe("Could not read from remote repository.");
    });

    it("still takes ssh's reason after another remote's progress", () => {
      const raw = [
        "Fetching origin",
        "From github.com:acme/repo",
        "   abc1234..def5678  main       -> origin/main",
        "Fetching backup",
        "Permission denied (publickey).",
        fatal
      ].join("\n");
      expect(formatGitError(new Error(raw))).toBe(
        "Permission denied (publickey). Could not read from remote repository."
      );
    });
  });

  // `status` crosses the bridge as one line and the batch dialog joins one
  // per ref (#533): every source of several lines comes out as one.
  describe("always gives one line", () => {
    it("joins several 'remote:' reasons with a space", () => {
      const raw = [
        "remote: error: GH006: Protected branch update failed for refs/heads/main.",
        "remote: error: Changes must be made through a pull request.",
        "To github.com:acme/repo.git",
        " ! [remote rejected] main -> main (protected branch hook declined)",
        "error: failed to push some refs to 'github.com:acme/repo.git'"
      ].join("\n");
      expect(formatGitError(new Error(raw))).toBe(
        "error: GH006: Protected branch update failed for refs/heads/main. " +
          "error: Changes must be made through a pull request."
      );
    });

    it("puts ssh's reason and git's fatal line on one line", () => {
      const raw =
        "Host key verification failed.\nfatal: Could not read from remote repository.\n\n" +
        "Please make sure you have the correct access rights\nand the repository exists.";
      expect(formatGitError(new Error(raw))).toBe(
        "Host key verification failed. Could not read from remote repository."
      );
    });

    it("gives exactly one 'label: reason' line per labelled failure", () => {
      const errors = new LabelledGitErrors([
        {
          label: "origin",
          error: new Error(
            "Fetching origin\nHost key verification failed.\n" +
              "fatal: Could not read from remote repository.\n\n" +
              "Please make sure you have the correct access rights\nand the repository exists."
          )
        },
        {
          label: "backup",
          error: new Error(
            "remote: Repository disabled.\nremote: Contact your administrator.\n" +
              "fatal: unable to access 'https://example.com/repo.git/'"
          )
        }
      ]);
      expect(formatGitError(errors).split("\n")).toEqual([
        "origin: Host key verification failed. Could not read from remote repository.",
        "backup: Repository disabled. Contact your administrator."
      ]);
    });
  });

  it("returns the first meaningful line when nothing is recognised", () => {
    expect(formatGitError(new Error("\n\nsomething unexpected happened\n"))).toBe(
      "something unexpected happened"
    );
  });

  it("handles non-Error inputs", () => {
    expect(formatGitError("plain string failure")).toBe("plain string failure");
  });

  it("returns the trimmed raw text when there are no non-empty lines", () => {
    expect(formatGitError(new Error("   \n  \n"))).toBe("");
  });
});

/** git's output for a push refused with `reason`, hints included. */
function rejectedPush(reason: string, hints: string[] = []): Error {
  return new Error(
    [
      "To github.com:acme/repo.git",
      ` ! [rejected]        main -> main (${reason})`,
      "error: failed to push some refs to 'github.com:acme/repo.git'",
      ...hints.map((hint) => `hint: ${hint}`)
    ].join("\n")
  );
}

describe("isRemoteUpdatedSinceCheckoutError", () => {
  it("recognises a lease refused because the remote tip was never integrated", () => {
    const error = rejectedPush("remote ref updated since checkout", [
      "Updates were rejected because the tip of the remote-tracking",
      "branch has been updated since the last checkout."
    ]);
    expect(isRemoteUpdatedSinceCheckoutError(error)).toBe(true);
  });

  it("does not claim a non-fast-forward rejection", () => {
    expect(isRemoteUpdatedSinceCheckoutError(rejectedPush("non-fast-forward"))).toBe(false);
  });

  it("does not claim a lease refused for stale info", () => {
    expect(isRemoteUpdatedSinceCheckoutError(rejectedPush("stale info"))).toBe(false);
  });

  it("does not claim an unrelated failure", () => {
    expect(
      isRemoteUpdatedSinceCheckoutError(
        new Error("fatal: 'nope' does not appear to be a git repository")
      )
    ).toBe(false);
    expect(isRemoteUpdatedSinceCheckoutError("plain string failure")).toBe(false);
  });
});

describe("isStaleLeaseInfoError", () => {
  it("recognises a lease refused because the tracking ref is missing or behind", () => {
    expect(isStaleLeaseInfoError(rejectedPush("stale info"))).toBe(true);
  });

  it("does not claim a lease refused for an unintegrated remote tip", () => {
    expect(isStaleLeaseInfoError(rejectedPush("remote ref updated since checkout"))).toBe(false);
  });

  it("does not claim a non-fast-forward rejection or an unrelated failure", () => {
    expect(isStaleLeaseInfoError(rejectedPush("non-fast-forward"))).toBe(false);
    expect(isStaleLeaseInfoError("plain string failure")).toBe(false);
  });
});

describe("isWorktreeRemovedMeanwhileError", () => {
  const says = (line: string) => isWorktreeRemovedMeanwhileError(new Error(line + "\n"));
  const gone = ": No such file or directory";

  it.each([
    "fatal: Invalid path '/r/.git/worktrees'",
    "fatal: Invalid path '/r/.git/worktrees/w'",
    "fatal: Invalid path '/it's here/project.git/worktrees/w'",
    "fatal: Invalid path 'C:/r/.git/worktrees'",
    "fatal: Invalid path 'C:\\r\\.git\\worktrees\\w'",
    "Invalid path '/r/.git/worktrees'",
    "fatal: failed to read /r/.git/worktrees/w/commondir",
    "fatal: failed to read .git/worktrees/w/commondir",
    // From the common dir itself (git 2.51).
    "fatal: failed to read worktrees/w/commondir",
    "fatal: failed to read C:/r/.git/worktrees/w/commondir"
  ])("recognises %s", (line) => {
    expect(says(line + gone)).toBe(true);
  });

  it.each([
    "fatal: Invalid path '/r/.git/modules/sub'",
    "fatal: Invalid path '/my-worktrees'",
    "fatal: Invalid path '/worktrees/project/.git'",
    "fatal: failed to read /r/.git/commondir",
    "fatal: failed to read /r/.git/worktrees/w/HEAD",
    "fatal: '/r/.git/worktrees' is not a working tree"
  ])("does not claim %s", (line) => {
    expect(says(line + gone)).toBe(false);
  });

  it("reads what git printed as it is, a string", () => {
    expect(isWorktreeRemovedMeanwhileError("fatal: Invalid path '/r/.git/worktrees'")).toBe(true);
    expect(isWorktreeRemovedMeanwhileError("plain string failure")).toBe(false);
  });
});
