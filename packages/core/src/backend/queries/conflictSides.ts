import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { looksBinary } from "@ging/core/backend/utils/binary";
import { decodesLosslessly, type FileCodec } from "@ging/core/backend/utils/fileText";
import type {
  ConflictSides,
  ConflictStages,
  LineRange,
  MergeBlock
} from "@ging/shared/backend/types";

/** One stage of an unmerged path in the index: its mode and blob id. */
type StageEntry = { mode: string; oid: string };

/** An unmerged path's stages, as the index has them now. */
export type ConflictIndex = {
  base: StageEntry | null;
  ours: StageEntry | null;
  theirs: StageEntry | null;
};

const NO_STAGES: ConflictIndex = { base: null, ours: null, theirs: null };

/** The blob ids of `index`, as the merge editor is told them. */
export function stageIds(index: ConflictIndex): ConflictStages {
  return {
    base: index.base?.oid ?? null,
    ours: index.ours?.oid ?? null,
    theirs: index.theirs?.oid ?? null
  };
}

/** Whether `file`, repository-relative, leads out of the repository or names
 *  none of its files: nothing of it is read or written. */
export function leavesRepository(file: string): boolean {
  if (file === "" || path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) return true;
  return file.split(/[\\/]/).some((part) => part === "..");
}

/**
 * The index's stages of `file`, repository-relative, taken as written — never
 * as a pattern (`:(literal)`) — and from the top of the repository
 * (`:(top)`): `git ls-files -u`. All `null` when it is not unmerged. Reads
 * the index without writing it.
 */
export async function readConflictIndex(git: SimpleGit, file: string): Promise<ConflictIndex> {
  if (leavesRepository(file)) return NO_STAGES;
  const out = await git.raw(["ls-files", "-u", "-z", "--full-name", "--", `:(top,literal)${file}`]);
  const index: { -readonly [K in keyof ConflictIndex]: ConflictIndex[K] } = { ...NO_STAGES };
  for (const record of out.split("\0")) {
    const match = /^(\d+) ([0-9a-f]+) ([123])\t([\s\S]*)$/.exec(record);
    if (match === null || match[4] !== file) continue;
    const entry = { mode: match[1], oid: match[2] };
    if (match[3] === "1") index.base = entry;
    else if (match[3] === "2") index.ours = entry;
    else index.theirs = entry;
  }
  return index;
}

/** A regular file's mode, executable or not: the only stages read as text. A
 *  symlink's stage holds its target and a submodule's a commit, which git
 *  never merges line by line either. */
const isRegularFile = (entry: StageEntry) => entry.mode === "100644" || entry.mode === "100755";

/** `file`'s path in the working tree of the repository `git` is in, checked
 *  not to lead out of it. */
async function workingPath(git: SimpleGit, file: string): Promise<string> {
  const top = (await git.revparse(["--show-toplevel"])).trim();
  return path.resolve(top, file);
}

/** The working tree's `full`, or empty when it is not there; `null` when it is
 *  larger than `limit` bytes, and not read then. */
async function readWorking(full: string, limit: number): Promise<Buffer | null> {
  try {
    if ((await fs.stat(full)).size > limit) return null;
    return await fs.readFile(full);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return Buffer.alloc(0);
    throw e;
  }
}

/** What `conflictSides` reads with: the codec of the `defaultFileEncoding`
 *  setting, and the most bytes it reads of any side or the working tree's
 *  file — the editor's `FILE_TEXT_LIMIT`. */
export type ConflictSidesOptions = { codec: FileCodec; limit: number };

/**
 * An unmerged `file`, repository-relative, as the merge editor reads it
 * (#703): each stage's blob id, and either why the editor cannot take it or
 * the base, ours and theirs (stages 1, 2 and 3; no stage 1 is an empty base,
 * as for add/add), the working tree's file, and the merge cut into blocks
 * (`mergeBlocks`).
 *
 * Not taken, in this order: a file that is not unmerged (`notConflicted`);
 * one a side deleted (`deleted`); a stage or the working tree's file larger
 * than `options.limit` (`tooLarge`); a stage that is not a regular file, a
 * stage or the working tree's file git would call binary, or one the codec
 * cannot read without loss — bytes its encoding has no character for, which
 * a save would write back as U+FFFD — (`binary`).
 *
 * Reads the index without writing it, and writes nothing in the repository:
 * the merge is run on copies in a temporary directory. Rejects when git
 * fails.
 */
export async function conflictSides(
  git: SimpleGit,
  file: string,
  options: ConflictSidesOptions
): Promise<ConflictSides> {
  const index = await readConflictIndex(git, file);
  const stages = stageIds(index);
  const refuse = (reason: Extract<ConflictSides, { mergeable: false }>["reason"]) => ({
    mergeable: false as const,
    reason,
    stages
  });
  if (index.ours === null && index.theirs === null && index.base === null) {
    return refuse("notConflicted");
  }
  if (index.ours === null || index.theirs === null) return refuse("deleted");
  const present = [index.base, index.ours, index.theirs].filter(
    (entry): entry is StageEntry => entry !== null
  );
  if (!present.every(isRegularFile)) return refuse("binary");

  const sizes = await Promise.all(
    present.map(async (entry) => Number((await git.raw(["cat-file", "-s", entry.oid])).trim()))
  );
  if (sizes.some((size) => size > options.limit)) return refuse("tooLarge");
  const working = await readWorking(await workingPath(git, file), options.limit);
  if (working === null) return refuse("tooLarge");

  const blob = (entry: StageEntry | null): Promise<Buffer> =>
    entry === null
      ? Promise.resolve(Buffer.alloc(0))
      : (git.binaryCatFile(["blob", entry.oid]) as Promise<Buffer>);
  const bytes = await Promise.all([blob(index.base), blob(index.ours), blob(index.theirs)]);
  const { codec } = options;
  if ([...bytes, working].some((b) => looksBinary(b) || !decodesLosslessly(codec, b))) {
    return refuse("binary");
  }

  const [base, ours, theirs] = bytes.map((b) => codec.decode(b));
  return {
    mergeable: true,
    stages,
    base,
    ours,
    theirs,
    working: codec.decode(working),
    blocks: await mergeBlocks(git, { base, ours, theirs })
  };
}

/** `text`'s lines, each with its line break; the last without one when the
 *  text ends without one. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** `line` without its line break. */
const bare = (line: string) => line.replace(/\r?\n$/, "");

/** `text` ending in a newline, unless it is empty: two texts that differ only
 *  in whether the last line has one read the same line for line. */
const withLastBreak = (text: string) => (text === "" || text.endsWith("\n") ? text : text + "\n");

/**
 * A conflict marker size none of `texts` can be mistaken for: longer than any
 * run of `<`, `|`, `=` or `>` a line of theirs starts with, and never less
 * than 32. A line of the file that merely looks like a marker — a file about
 * merging, or one committed with a conflict in it — then stays text.
 */
function markerSize(texts: readonly string[]): number {
  let longest = 0;
  for (const text of texts) {
    for (const match of text.matchAll(/^([<|=>])\1*/gm)) {
      longest = Math.max(longest, match[0].length);
    }
  }
  return Math.max(32, longest + 1);
}

/** A piece of `git merge-file`'s output: merged text, or a conflict's three
 *  texts as it wrote them. */
type Piece =
  | { kind: "merged"; text: string }
  | { kind: "conflict"; ours: string; base: string; theirs: string };

/** `output` of `git merge-file -p --diff3 --marker-size=<size>` with the
 *  labels ours, base and theirs, cut at its markers. */
function parseMerge(output: string, size: number): Piece[] {
  const open = `${"<".repeat(size)} ours`;
  const baseMark = `${"|".repeat(size)} base`;
  const middle = "=".repeat(size);
  const close = `${">".repeat(size)} theirs`;
  const pieces: Piece[] = [];
  let merged = "";
  let conflict: { ours: string; base: string; theirs: string } | null = null;
  let side: "ours" | "base" | "theirs" = "ours";
  for (const line of splitLines(output)) {
    const marker = bare(line);
    if (conflict === null) {
      if (marker === open) {
        if (merged !== "") pieces.push({ kind: "merged", text: merged });
        merged = "";
        conflict = { ours: "", base: "", theirs: "" };
        side = "ours";
      } else {
        merged += line;
      }
    } else if (marker === baseMark && side === "ours") {
      side = "base";
    } else if (marker === middle && side !== "theirs") {
      side = "theirs";
    } else if (marker === close && side === "theirs") {
      pieces.push({ kind: "conflict", ...conflict });
      conflict = null;
    } else {
      conflict[side] += line;
    }
  }
  if (merged !== "") pieces.push({ kind: "merged", text: merged });
  return pieces;
}

/** A hunk of `git diff -U0`: lines `[sideStart, sideStart + sideCount)` of the
 *  side became `[mergedStart, mergedStart + mergedCount)`, 0-based. */
type Hunk = { sideStart: number; sideCount: number; mergedStart: number; mergedCount: number };

function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const sideCount = m[2] === undefined ? 1 : Number(m[2]);
    const mergedCount = m[4] === undefined ? 1 : Number(m[4]);
    // An empty side of a hunk names the line it follows, not its first.
    hunks.push({
      sideStart: sideCount === 0 ? Number(m[1]) : Number(m[1]) - 1,
      sideCount,
      mergedStart: mergedCount === 0 ? Number(m[3]) : Number(m[3]) - 1,
      mergedCount
    });
  }
  return hunks;
}

/** Temporary files in one directory, removed together. */
type Scratch = { file(name: string, text: string): Promise<string> };

/**
 * Where each conflict's `pick` side sits in `sideText`, that side's whole
 * file, with the conflict's text exactly as the file has it, a last line
 * without a newline included.
 *
 * `git merge-file` says only where a conflict sits in the merge, whose clean
 * stretches also hold the other side's changes. So the merge is rebuilt with
 * every conflict taken from this side, and diffed against the side's file
 * (`git diff --no-index -U0`): what differs is the other side's clean
 * changes, and a conflict sits where it does in the rebuilt merge, moved by
 * the lines those changes added or removed before it. Should a conflict's
 * lines not be found there — a diff that matched them up otherwise — they
 * are looked for in order after the one before it, and failing that the
 * place is kept with the text `git merge-file` wrote.
 */
async function locate(
  git: SimpleGit,
  scratch: Scratch,
  pieces: readonly Piece[],
  sideText: string,
  pick: "ours" | "theirs"
): Promise<{ range: LineRange; text: string }[]> {
  const rebuilt: string[] = [];
  const conflicts: { at: number; lines: string[]; written: string }[] = [];
  for (const piece of pieces) {
    if (piece.kind === "merged") {
      rebuilt.push(...splitLines(piece.text));
    } else {
      const own = splitLines(piece[pick]);
      conflicts.push({ at: rebuilt.length, lines: own, written: piece[pick] });
      rebuilt.push(...own);
    }
  }
  const side = splitLines(sideText);
  const same = withLastBreak(rebuilt.join("")) === withLastBreak(sideText);
  const hunks = same
    ? []
    : parseHunks(
        await git.raw([
          // The scratch files are not the repository's: no line ending is
          // converted, nor warned of on stderr, which would fail the read.
          "-c",
          "core.autocrlf=false",
          "-c",
          "core.safecrlf=false",
          "diff",
          "--no-index",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--diff-algorithm=myers",
          "-U0",
          "--",
          await scratch.file(`${pick}.side`, withLastBreak(sideText)),
          await scratch.file(`${pick}.rebuilt`, withLastBreak(rebuilt.join("")))
        ])
      );

  const matchesAt = (start: number, want: readonly string[]) =>
    start >= 0 &&
    start + want.length <= side.length &&
    want.every((line, i) => bare(side[start + i]) === bare(line));

  let after = 0;
  return conflicts.map(({ at, lines, written }) => {
    let start = at;
    for (const hunk of hunks) {
      if (hunk.mergedStart + hunk.mergedCount <= at) start += hunk.sideCount - hunk.mergedCount;
    }
    if (!matchesAt(start, lines)) {
      let found = -1;
      for (let i = after; i + lines.length <= side.length && found < 0; i++) {
        if (matchesAt(i, lines)) found = i;
      }
      if (found < 0) {
        start = Math.min(Math.max(start, after), side.length);
        after = start + lines.length;
        return { range: { start: start + 1, count: lines.length }, text: written };
      }
      start = found;
    }
    after = start + lines.length;
    return {
      range: { start: start + 1, count: lines.length },
      text: side.slice(start, start + lines.length).join("")
    };
  });
}

/**
 * The three-way merge of `ours` and `theirs` from `base`, in file order: the
 * text git merged cleanly, and each conflict with its three texts and where
 * its ours and theirs texts sit in their own files.
 *
 * Merged by `git merge-file -p --diff3` on copies in a temporary directory,
 * as UTF-8 — the texts are already decoded — with a marker size longer than
 * any marker-like line the texts hold (`markerSize`), so that only git's own
 * markers are read as markers. With the histogram diff `git merge` (ort)
 * uses, so that the conflicts are the ones it left: merge-file's own default,
 * myers, can merge cleanly what it did not. A git older than 2.44 has no
 * `--diff-algorithm` for merge-file, and merges with its default.
 */
async function mergeBlocks(
  git: SimpleGit,
  texts: { base: string; ours: string; theirs: string }
): Promise<MergeBlock[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ging-merge-"));
  const scratch: Scratch = {
    file: async (name, text) => {
      const file = path.join(dir, name);
      await fs.writeFile(file, text, "utf8");
      return file;
    }
  };
  try {
    const size = markerSize([texts.base, texts.ours, texts.theirs]);
    const files = [
      await scratch.file("ours", texts.ours),
      await scratch.file("base", texts.base),
      await scratch.file("theirs", texts.theirs)
    ];
    // `-q`: a conflict is no warning. git then writes nothing on stderr, and
    // its exit code — the number of conflicts — is not taken for a failure.
    const merge = (algorithm: string[]) =>
      git.raw([
        "merge-file",
        "-p",
        "-q",
        "--diff3",
        ...algorithm,
        `--marker-size=${size}`,
        "-L",
        "ours",
        "-L",
        "base",
        "-L",
        "theirs",
        ...files
      ]);
    let output: string;
    try {
      output = await merge(["--diff-algorithm=histogram"]);
    } catch (e) {
      if (!String(e).includes("diff-algorithm")) throw e;
      output = await merge([]);
    }
    const pieces = parseMerge(output, size);
    const inOurs = await locate(git, scratch, pieces, texts.ours, "ours");
    const inTheirs = await locate(git, scratch, pieces, texts.theirs, "theirs");
    let n = 0;
    return pieces.map((piece, i) => {
      if (piece.kind === "merged") return piece;
      const ours = inOurs[n];
      const theirs = inTheirs[n++];
      // git ends a side's text with a newline before the marker after it,
      // also when the file's last line has none: the base's is taken back
      // off when the conflict ends the file.
      const endsFile = i === pieces.length - 1 && !texts.base.endsWith("\n");
      return {
        kind: "conflict",
        ours: ours.text,
        base: endsFile ? piece.base.replace(/\r?\n$/, "") : piece.base,
        theirs: theirs.text,
        oursLines: ours.range,
        theirsLines: theirs.range
      };
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
