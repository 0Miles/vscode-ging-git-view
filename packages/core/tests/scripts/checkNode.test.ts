import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { makeTempDir, rmrf } from "@ging/core/tests/helpers";

/**
 * `scripts/check-node.js` runs as the root's `pnpm:devPreinstall` (#602): its
 * contract with `pnpm install` is its exit code, and a message saying which
 * Node it wants. So these spawn the real script, on this test's own Node,
 * against a throwaway package.json, as checkAdr.test.ts does.
 */

const SCRIPT = fileURLToPath(new URL("../../../../scripts/check-node.js", import.meta.url));
const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  dirs.splice(0).forEach(rmrf);
});

/** The script's run against a package.json whose `engines.node` is `range`. */
function check(range: string | undefined) {
  const dir = makeTempDir("ngg-check-node-");
  dirs.push(dir);
  const manifest = range === undefined ? {} : { engines: { node: range } };
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
  return cp.spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
}

describe("check-node", () => {
  it.each([">=1.0.0", "^1.0.0 || >=1.0.0", ">= 1.0.0"])("lets a Node %s takes install", (range) => {
    const run = check(range);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it.each([">=999.0.0", "^1.0.0 || >=999.0.0", "^999.0.0"])(
    "stops a Node %s does not take, saying which it wants",
    (range) => {
      const run = check(range);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("Unsupported engine");
      expect(run.stderr).toContain(range);
      expect(run.stderr).toContain(process.versions.node);
    }
  );

  it("stops on a range it cannot read rather than guess", () => {
    const run = check("~1.0");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('unknown range "~1.0"');
  });

  it("lets any Node install where there is no engines.node", () => {
    expect(check(undefined).status).toBe(0);
  });

  // The suites run on a Node the repo takes, so the repo's own range takes it.
  it("lets this Node install this repository", () => {
    const run = cp.spawnSync(process.execPath, [SCRIPT, REPO], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });
});
