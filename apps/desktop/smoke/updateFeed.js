#!/usr/bin/env node
/*
 * desktop-release.yml's check of the update feed electron-builder wrote beside
 * the installers (ADR-0040), before anything is uploaded: latest.yml for the
 * Windows installer, latest-linux.yml for the AppImage. electron-updater reads
 * that file from the Release and downloads what it names, checking the
 * download against its sha512, so the feed has to be the build's own:
 *
 * - its version is the one the installers were built as;
 * - every file it names is there beside it, of the size and sha512 it says;
 * - with --blockmap, each also has its .blockmap (the NSIS installer's, for
 *   a differential download; the AppImage carries its own inside).
 *
 *   node apps/desktop/smoke/updateFeed.js <feed> <version> [--blockmap]
 *
 * Plain CommonJS on bare Node, as installedApp.js is. Exits 1 on the first
 * thing that does not hold.
 */

"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function log(line) {
  process.stdout.write(`${line}\n`);
}

function fail(message) {
  process.stderr.write(`update feed: ${message}\n`);
  process.exit(1);
}

/** A scalar as electron-builder's YAML writes it: quoted or not. */
function scalar(text) {
  const trimmed = text.trim();
  const quoted = /^'(.*)'$|^"(.*)"$/.exec(trimmed);
  return quoted === null ? trimmed : (quoted[1] ?? quoted[2]);
}

/**
 * The feed's version and files. The feed is electron-builder's own
 * (app-builder-lib's updateInfoBuilder): `version`, then `files`, each an
 * `url`, `sha512` and `size` in that order. Read line by line rather than
 * with a YAML parser, which the release job does not have outside the
 * workspace's dependencies.
 */
function readFeed(text) {
  const version = /^version: (.+)$/m.exec(text);
  const files = [];
  const entry = /^ {2}- url: (.+)\r?\n {4}sha512: (.+)\r?\n {4}size: (\d+)\s*$/gm;
  for (const match of text.matchAll(entry)) {
    files.push({ url: scalar(match[1]), sha512: scalar(match[2]), size: Number(match[3]) });
  }
  return { version: version === null ? null : scalar(version[1]), files };
}

function sha512Of(file) {
  return crypto.createHash("sha512").update(fs.readFileSync(file)).digest("base64");
}

function main() {
  const [feed, version, ...flags] = process.argv.slice(2);
  if (feed === undefined || version === undefined) {
    fail("usage: updateFeed.js <feed> <version> [--blockmap]");
  }
  const blockmap = flags.includes("--blockmap");
  if (!fs.existsSync(feed)) fail(`no ${feed}`);
  const text = fs.readFileSync(feed, "utf8");
  log(`${feed}:\n${text.trimEnd()}`);
  const read = readFeed(text);
  if (read.version !== version) fail(`version ${read.version}, not ${version}`);
  if (read.files.length === 0) fail("names no file");
  const dir = path.dirname(feed);
  for (const { url, sha512, size } of read.files) {
    const file = path.join(dir, url);
    if (!fs.existsSync(file)) fail(`names ${url}, which is not beside it`);
    const actualSize = fs.statSync(file).size;
    if (actualSize !== size) fail(`${url} is ${actualSize} bytes, the feed says ${size}`);
    if (sha512Of(file) !== sha512) fail(`${url}'s sha512 is not the feed's`);
    if (blockmap && !fs.existsSync(`${file}.blockmap`)) fail(`no ${url}.blockmap`);
    log(
      `update feed: ${url} (${size} bytes) matches its sha512${blockmap ? ", with its .blockmap" : ""}`
    );
  }
  log(`update feed: ${path.basename(feed)} is version ${version}'s`);
}

if (require.main === module) main();

module.exports = { readFeed };
