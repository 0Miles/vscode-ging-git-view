import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitSh, shFromExecPath } from "@ging/core/tests/gitSh";

describe("shFromExecPath", () => {
  // A Git for Windows install of the test's own: `<prefix>/bin/sh.exe` beside
  // `<prefix>/mingw64/libexec/git-core`, forward slashes as git prints them.
  let prefix: string;
  beforeEach(() => {
    prefix = fs.mkdtempSync(path.join(os.tmpdir(), "ging-git-sh-")).split("\\").join("/");
    fs.mkdirSync(`${prefix}/mingw64/libexec/git-core`, { recursive: true });
  });
  afterEach(() => fs.rmSync(prefix, { recursive: true, force: true }));

  it("finds <prefix>/bin/sh.exe from <prefix>/mingw64/libexec/git-core", () => {
    fs.mkdirSync(`${prefix}/bin`);
    fs.writeFileSync(`${prefix}/bin/sh.exe`, "");
    expect(shFromExecPath(`${prefix}/mingw64/libexec/git-core\n`)).toEqual({
      sh: `${prefix}/bin/sh.exe`
    });
  });

  it("reads an exec path with backslashes and a trailing one", () => {
    fs.mkdirSync(`${prefix}/bin`);
    fs.writeFileSync(`${prefix}/bin/sh.exe`, "");
    const execPath = `${prefix}/mingw64/libexec/git-core/`.split("/").join("\\");
    expect(shFromExecPath(execPath)).toEqual({ sh: `${prefix}/bin/sh.exe` });
  });

  it("reports which sh.exe it did not find, and the exec path it came from", () => {
    const res = shFromExecPath(`${prefix}/mingw64/libexec/git-core\n`);
    expect(res.sh).toBeUndefined();
    expect(res.missing).toBe(
      `Git for Windows' sh.exe: no ${prefix}/bin/sh.exe ` +
        `(looked in <prefix>/bin of git's exec path "${prefix}/mingw64/libexec/git-core")`
    );
  });

  it("reports an exec path not laid out as Git for Windows' as no sh found", () => {
    const res = shFromExecPath("/usr/lib/git-core");
    expect(res.sh).toBeUndefined();
    expect(res.missing).toMatch(/Git for Windows' sh\.exe: git's exec path "\/usr\/lib\/git-core"/);
  });
});

describe("gitSh", () => {
  it("takes the sh on PATH off Windows, as before", () => {
    expect(gitSh("linux")).toEqual({ sh: "sh" });
    expect(gitSh("darwin")).toEqual({ sh: "sh" });
  });
});
