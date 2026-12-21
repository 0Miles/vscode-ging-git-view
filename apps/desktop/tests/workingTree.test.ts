import { describe, expect, it } from "vitest";

import { createDesktopL10n } from "@ging/desktop/ports/l10n";
import { workingTreeStrings } from "@ging/desktop/workingTree";

// The working tree panel's words (#403), as the main process sends them.

describe("workingTreeStrings", () => {
  it("names the platform's commit shortcut", () => {
    const l10n = createDesktopL10n("en");

    expect(workingTreeStrings(l10n, "darwin").message).toBe("Commit message (⌘Enter to commit)");
    expect(workingTreeStrings(l10n, "win32").message).toBe("Commit message (Ctrl+Enter to commit)");
    expect(workingTreeStrings(l10n, "linux").message).toBe("Commit message (Ctrl+Enter to commit)");
  });

  it("words amend and sign-off in every language, leaving the branches to the panel (#407)", () => {
    for (const locale of ["en", "zh-tw", "zh-cn"]) {
      const strings = workingTreeStrings(createDesktopL10n(locale), "linux");
      const words = [
        strings.amend,
        strings.amendCommit,
        strings.signOff,
        strings.signOffDetail,
        strings.amendPushed,
        strings.amendPushedConfirm,
        strings.identityUnknown,
        ...Object.values(strings.cannotAmend)
      ];
      // A missing key comes back as the key itself.
      for (const word of words) expect(word, locale).not.toMatch(/^desktop\.workingTree\./);
      expect(new Set(Object.values(strings.cannotAmend)).size, locale).toBe(5);
      expect(strings.amendPushed, locale).toContain("{0}");
    }
  });

  it("titles the panel as VS Code titles its Changes view, and leaves the count to the panel", () => {
    // The side views' Changes view (#403), named in each language as VS
    // Code's own is — the same word as its unstaged group's, as there.
    for (const [locale, title] of [
      ["en", "Changes"],
      ["zh-tw", "變更"],
      ["zh-cn", "更改"]
    ]) {
      const strings = workingTreeStrings(createDesktopL10n(locale), "linux");
      expect(strings.title, locale).toBe(title);
      expect(strings.refresh, locale).toBe(createDesktopL10n(locale).t("desktop.sideView.refresh"));
      expect(strings.more, locale).toContain("{0}");
    }
  });

  it("words a conflict's buttons as the graph's banner does, and leaves the operation to the panel (#410)", () => {
    const l10n = createDesktopL10n("en");
    const strings = workingTreeStrings(l10n, "linux");

    expect(strings.markResolved).toBe(l10n.t("conflict.markResolved"));
    expect([strings.continue, strings.abort]).toEqual(["Continue", "Abort"]);
    expect(strings.inProgress.replace("{0}", strings.operations.cherrypick)).toBe(
      "Cherry-pick in progress"
    );
    for (const locale of ["zh-tw", "zh-cn"]) {
      const translated = workingTreeStrings(createDesktopL10n(locale), "linux");
      expect(translated.openConflict, locale).not.toBe(strings.openConflict);
      expect(translated.openInMergeEditor, locale).not.toBe(strings.openInMergeEditor);
      expect(translated.openInMergeTool, locale).not.toBe(strings.openInMergeTool);
      expect(translated.inProgress, locale).toContain("{0}");
    }
  });

  it("words a rebase moving child branches as the graph's banner does, left for the panel to fill in (#702)", () => {
    expect(workingTreeStrings(createDesktopL10n("en"), "linux").childRebase).toEqual({
      progress: "Moving {0} — branches left to move: {1}",
      remaining: "Branches left to move: {0}"
    });
    for (const locale of ["zh-tw", "zh-cn"]) {
      const { childRebase } = workingTreeStrings(createDesktopL10n(locale), "linux");
      expect(childRebase.progress, locale).toMatch(/^正在搬 \{0\}，.*\{1\}/);
      expect(childRebase.remaining, locale).toContain("{0}");
    }
  });
});
