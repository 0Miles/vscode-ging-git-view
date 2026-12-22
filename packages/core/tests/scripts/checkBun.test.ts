import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { makeTempDir, rmrf } from "@ging/core/tests/helpers";

/**
 * `scripts/check-bun.js` runs as the root's `preinstall` (#602, ADR-0044): its
 * contract with `bun install` is its exit code, and a message saying which bun
 * it wants. So these spawn the real script on bun, against a throwaway
 * package.json, as checkAdr.test.ts does. The tests themselves run on Node
 * (scripts/vitest-on-node.js), which hands them bun as GING_BUN.
 */

const BUN = process.env.GING_BUN ?? "bun";

const SCRIPT = fileURLToPath(new URL("../../../../scripts/check-bun.js", import.meta.url));
const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  dirs.splice(0).forEach(rmrf);
});

/** The script's run against a package.json whose `engines.bun` is `range`. */
function check(range: string | undefined) {
  const dir = makeTempDir("ngg-check-bun-");
  dirs.push(dir);
  const manifest = range === undefined ? {} : { engines: { bun: range } };
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
  return cp.spawnSync(BUN, [SCRIPT, dir], { encoding: "utf8" });
}

describe("check-bun", () => {
  it.each([">=1.0.0", "^1.0.0 || >=1.0.0", ">= 1.0.0"])("lets a bun %s takes install", (range) => {
    const run = check(range);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it.each([">=999.0.0", "^0.1.0 || >=999.0.0", "^999.0.0"])(
    "stops a bun %s does not take, saying which it wants",
    (range) => {
      const run = check(range);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("Unsupported engine");
      expect(run.stderr).toContain(range);
      expect(run.stderr).toMatch(/this is bun \d+\.\d+\.\d+/);
    }
  );

  it("stops on a range it cannot read rather than guess", () => {
    const run = check("~1.0");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('unknown range "~1.0"');
  });

  it("lets any bun install where there is no engines.bun", () => {
    expect(check(undefined).status).toBe(0);
  });

  it("stops Node, saying bun installs", () => {
    const dir = makeTempDir("ngg-check-bun-");
    dirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ engines: { bun: ">=1.0.0" } })
    );
    // This test's own runtime: Node.
    const run = cp.spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("bun install");
  });

  // The suites run on a bun the repo takes, so the repo's own range takes it.
  it("lets this bun install this repository", () => {
    const run = cp.spawnSync(BUN, [SCRIPT, REPO], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });
});
