import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import {
  MergeResultError,
  saveMergeFacts,
  saveMergeResult
} from "@ging/core/backend/actions/mergeResult";
import { fileCodec } from "@ging/core/backend/queries/commitFileContent";
import { unmergedFiles } from "@ging/core/backend/queries/unmergedFiles";
import type { ConflictStages } from "@ging/shared/backend/types";

import { git, makeMergeConflict, out, rawOut, rev, rmrf } from "@ging/core/tests/helpers";

const cleanUp: string[] = [];
afterEach(() => {
  cleanUp.splice(0).forEach(rmrf);
});

/** A merge of side into main that conflicts on "m" and on "other". */
function conflicted(): string {
  const repo = makeMergeConflict(["m", "other"]);
  cleanUp.push(repo);
  return repo;
}

/** The stages of `file` as the index has them now, read by git itself. */
const stagesOf = (repo: string, file: string): ConflictStages => ({
  base: rev(repo, `:1:${file}`),
  ours: rev(repo, `:2:${file}`),
  theirs: rev(repo, `:3:${file}`)
});

const read = (repo: string, file: string) => fs.readFileSync(path.join(repo, file), "utf8");

/** What `saveMergeResult` threw, or null when it went through. */
async function failureOf(run: Promise<void>): Promise<unknown> {
  try {
    await run;
    return null;
  } catch (e) {
    return e;
  }
}

describe("saveMergeResult", () => {
  it("writes the result into the working tree and marks the file resolved, the merge still going and the other conflict left", async () => {
    const repo = conflicted();

    await saveMergeResult(
      simpleGit(repo),
      { filePath: "m", text: "resolved\n", expectedStages: stagesOf(repo, "m") },
      fileCodec("utf8")
    );

    expect(read(repo, "m")).toBe("resolved\n");
    expect(await unmergedFiles(simpleGit(repo))).toEqual(["other"]);
    expect(rawOut(repo, "show", ":m")).toBe("resolved\n");
    expect(fs.existsSync(path.join(repo, ".git", "MERGE_HEAD"))).toBe(true);
  });

  it("writes the result in the encoding it is given", async () => {
    const repo = conflicted();

    await saveMergeResult(
      simpleGit(repo),
      { filePath: "m", text: "café\n", expectedStages: stagesOf(repo, "m") },
      fileCodec("latin1")
    );

    expect(fs.readFileSync(path.join(repo, "m"))).toEqual(
      Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
    );
  });

  it.each([
    ["the base", 1],
    ["ours", 2],
    ["theirs", 3]
  ])(
    "refuses, writing nothing, when %s is no longer the blob the editor read",
    async (_, stage) => {
      const repo = conflicted();
      const read0 = stagesOf(repo, "m");
      // That one stage alone is replaced in the index behind the editor's back.
      const blob = cp
        .execFileSync("git", ["hash-object", "-w", "--stdin"], {
          cwd: repo,
          input: `another stage ${stage}\n`
        })
        .toString()
        .trim();
      cp.execFileSync("git", ["update-index", "--index-info"], {
        cwd: repo,
        input: `100644 ${blob} ${stage}\tm\n`
      });
      expect(rev(repo, `:${stage}:m`)).toBe(blob);
      const before = read(repo, "m");

      const error = await failureOf(
        saveMergeResult(
          simpleGit(repo),
          { filePath: "m", text: "resolved\n", expectedStages: read0 },
          fileCodec("utf8")
        )
      );

      expect(error).toBeInstanceOf(MergeResultError);
      expect(saveMergeFacts(error)).toEqual({ saveMergeFailure: "stagesChanged" });
      expect(read(repo, "m")).toBe(before);
      expect(await unmergedFiles(simpleGit(repo))).toEqual(["m", "other"]);
    }
  );

  it("refuses, writing nothing, when the file was resolved meanwhile", async () => {
    const repo = conflicted();
    const read0 = stagesOf(repo, "m");
    fs.writeFileSync(path.join(repo, "m"), "resolved elsewhere\n");
    git(["add", "m"], repo);

    const error = await failureOf(
      saveMergeResult(
        simpleGit(repo),
        { filePath: "m", text: "resolved\n", expectedStages: read0 },
        fileCodec("utf8")
      )
    );

    expect(saveMergeFacts(error)).toEqual({ saveMergeFailure: "notConflicted" });
    expect(read(repo, "m")).toBe("resolved elsewhere\n");
    expect(out(repo, "status", "--short", "--", "m")).toBe("M  m");
  });

  it("refuses a path that leads out of the repository, writing nothing", async () => {
    const repo = conflicted();
    const outside = path.join(path.dirname(repo), `${path.basename(repo)}-outside`);
    cleanUp.push(outside);

    const error = await failureOf(
      saveMergeResult(
        simpleGit(repo),
        {
          filePath: `../${path.basename(outside)}`,
          text: "x\n",
          expectedStages: { base: null, ours: null, theirs: null }
        },
        fileCodec("utf8")
      )
    );

    expect(saveMergeFacts(error)).toEqual({ saveMergeFailure: "notConflicted" });
    expect(fs.existsSync(outside)).toBe(false);
  });

  it("reports nothing beyond its status for a failure it did not judge", () => {
    expect(saveMergeFacts(new Error("git failed"))).toEqual({ saveMergeFailure: null });
    expect(saveMergeFacts(null)).toEqual({ saveMergeFailure: null });
  });
});
