import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  isChannelFile,
  startUpdateFeed,
  type UpdateFeed,
  updateFiles,
  withWrongSha512
} from "@ging/desktop/e2e/updateFeed";

// The update E2E's local feed (#712, autoUpdate.spec.ts): the folder an
// electron-builder build wrote, served on 127.0.0.1 as a generic provider's
// server, every request kept in the order it came.

/** latest.yml as electron-builder writes it for an NSIS build. */
const LATEST_YML = `version: 0.0.2
files:
  - url: GING-Setup-0.0.2-x64.exe
    sha512: Bv7oUvcLDhGqxjVkb3MbbfP2wPHf02mQKNx4M5qHT3W5xTzX9ZcmlOOBEhKk7a2RA0cVpdj5Tch/s3dXfkJPPQ==
    size: 104857600
path: GING-Setup-0.0.2-x64.exe
sha512: Bv7oUvcLDhGqxjVkb3MbbfP2wPHf02mQKNx4M5qHT3W5xTzX9ZcmlOOBEhKk7a2RA0cVpdj5Tch/s3dXfkJPPQ==
releaseDate: '2026-12-16T08:00:00.000Z'
`;

/** latest-linux.yml for an AppImage, its blockmap size in the entry. */
const LATEST_LINUX_YML = `version: 0.0.2
files:
  - url: GING-0.0.2.AppImage
    sha512: 'kV0eTmqnQbP6vNkW9jR5p6t8T0XGf8VbCwQhUOe7d0n8V8m+3ZQyb0d3sJq6r1o2b4vGv2y2y8jGfJ+0p7Wb3A=='
    size: 115343360
    blockMapSize: 120543
path: GING-0.0.2.AppImage
sha512: 'kV0eTmqnQbP6vNkW9jR5p6t8T0XGf8VbCwQhUOe7d0n8V8m+3ZQyb0d3sJq6r1o2b4vGv2y2y8jGfJ+0p7Wb3A=='
releaseDate: '2026-12-16T08:00:00.000Z'
`;

const ORIGINAL_SHA =
  "Bv7oUvcLDhGqxjVkb3MbbfP2wPHf02mQKNx4M5qHT3W5xTzX9ZcmlOOBEhKk7a2RA0cVpdj5Tch/s3dXfkJPPQ==";

describe("updateFiles", () => {
  it("names the installer a channel file points at, once", () => {
    expect(updateFiles(LATEST_YML)).toEqual(["GING-Setup-0.0.2-x64.exe"]);
  });

  it("reads quoted and unquoted entries alike", () => {
    expect(updateFiles(LATEST_LINUX_YML)).toEqual(["GING-0.0.2.AppImage"]);
  });
});

/** `yml` with its checksums blanked out. */
const withoutSha512 = (yml: string) => yml.replaceAll(/sha512: .*/g, "sha512: _");

describe("withWrongSha512", () => {
  it("replaces every sha512 with another checksum of the same form", () => {
    const wrong = withWrongSha512(LATEST_YML);
    const sums = [...wrong.matchAll(/sha512: (\S+)/g)].map(([, sum]) => sum);
    expect(sums).toHaveLength(2);
    for (const sum of sums) {
      expect(sum).not.toBe(ORIGINAL_SHA);
      // A sha512 in base64: 64 bytes.
      expect(Buffer.from(sum!, "base64")).toHaveLength(64);
    }
  });

  it("keeps everything else as it was", () => {
    expect(withoutSha512(withWrongSha512(LATEST_YML))).toBe(withoutSha512(LATEST_YML));
    expect(withoutSha512(withWrongSha512(LATEST_LINUX_YML))).toBe(withoutSha512(LATEST_LINUX_YML));
  });
});

describe("isChannelFile", () => {
  it("is a latest*.yml", () => {
    expect(isChannelFile("latest.yml")).toBe(true);
    expect(isChannelFile("latest-linux.yml")).toBe(true);
    expect(isChannelFile("GING-Setup-0.0.2-x64.exe")).toBe(false);
    expect(isChannelFile("GING-Setup-0.0.2-x64.exe.blockmap")).toBe(false);
    expect(isChannelFile("builder-debug.yml")).toBe(false);
  });
});

describe("startUpdateFeed", () => {
  let dir: string;
  let feed: UpdateFeed | null = null;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "ging-feed-"));
    writeFileSync(path.join(dir, "latest.yml"), LATEST_YML);
    writeFileSync(path.join(dir, "GING-Setup-0.0.2-x64.exe"), "the installer's bytes");
    mkdirSync(path.join(dir, "win-unpacked"));
    writeFileSync(path.join(dir, "win-unpacked", "GING.exe"), "not served");
  });

  afterEach(async () => {
    await feed?.close();
    feed = null;
    rmSync(dir, { recursive: true, force: true });
  });

  const get = (file: string, headers: Record<string, string> = {}) =>
    fetch(new URL(file, feed!.url), { headers });

  it("is on 127.0.0.1, at the port asked for or one the system picks", async () => {
    feed = await startUpdateFeed({ dir });
    expect(feed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it("serves the folder's files and keeps each request, in order", async () => {
    feed = await startUpdateFeed({ dir });
    const yml = await get("latest.yml?noCache=1abc");
    expect(yml.status).toBe(200);
    expect(await yml.text()).toBe(LATEST_YML);
    const installer = await get("GING-Setup-0.0.2-x64.exe");
    expect(installer.status).toBe(200);
    expect(await installer.text()).toBe("the installer's bytes");
    expect(feed.requests).toEqual([
      { method: "GET", file: "latest.yml", range: null },
      { method: "GET", file: "GING-Setup-0.0.2-x64.exe", range: null }
    ]);
  });

  it("answers a range with the whole file, and says it takes none", async () => {
    feed = await startUpdateFeed({ dir });
    const partial = await get("GING-Setup-0.0.2-x64.exe", { Range: "bytes=0-3" });
    expect(partial.status).toBe(200);
    expect(partial.headers.get("accept-ranges")).toBeNull();
    expect(await partial.text()).toBe("the installer's bytes");
    expect(feed.requests).toEqual([
      { method: "GET", file: "GING-Setup-0.0.2-x64.exe", range: "bytes=0-3" }
    ]);
  });

  it("serves nothing outside the folder's own files, and keeps those requests too", async () => {
    feed = await startUpdateFeed({ dir });
    expect((await get("GING-Setup-0.0.1-x64.exe.blockmap")).status).toBe(404);
    expect((await get("win-unpacked/GING.exe")).status).toBe(404);
    expect((await get("%2E%2E%2Fsecret")).status).toBe(404);
    expect(feed.requests.map(({ file }) => file)).toEqual([
      "GING-Setup-0.0.1-x64.exe.blockmap",
      "win-unpacked/GING.exe",
      "../secret"
    ]);
  });

  it("serves the channel files with wrong checksums when asked to, the installer as it is", async () => {
    feed = await startUpdateFeed({ dir, wrongSha512: true });
    const yml = await (await get("latest.yml")).text();
    expect(yml).not.toContain(ORIGINAL_SHA);
    expect(yml).toBe(withWrongSha512(LATEST_YML));
    expect(await (await get("GING-Setup-0.0.2-x64.exe")).text()).toBe("the installer's bytes");
  });

  it("listens at the port it is given", async () => {
    const first = await startUpdateFeed({ dir });
    const port = Number(new URL(first.url).port);
    await first.close();
    feed = await startUpdateFeed({ dir, port });
    expect(feed.url).toBe(`http://127.0.0.1:${port}/`);
  });
});
