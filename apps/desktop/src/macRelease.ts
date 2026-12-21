/* macOS's look at the latest release (ADR-0040): the packaged mac app is only
 * ad-hoc signed, so it cannot replace itself (Squirrel.Mac takes only a
 * Developer ID signed app). It reads which release is the latest and whether
 * that release has the DMG for this Mac, and the update controller
 * (updates.ts) tells the user, who downloads it. Kept apart from Electron so
 * vitest can drive it with a fake probe (ADR-0032).
 *
 * The latest release is where GitHub's `releases/latest` redirects to: the
 * page of the latest release that is neither a draft nor a pre-release,
 * `releases/tag/<tag>`. Two requests to github.com, neither through GitHub's
 * API (whose unauthenticated limit is per address) nor with a token. */

/** This repository's releases: where a version is downloaded by hand, and
 *  where the copies that do not update themselves are sent. */
export const RELEASES_URL = "https://github.com/0Miles/vscode-ging-git-view/releases";

/** The network, as far as the look uses it: main.ts's is Electron's `net`,
 *  which goes through the system's proxy as electron-updater does. */
export type ReleaseProbe = {
  /** Where `url` redirects to, the redirect not followed; `null` when it
   *  answers without one. */
  redirectOf(url: string): Promise<string | null>;
  /** Whether `url` is there: a HEAD request, redirects followed, answered
   *  2xx. */
  exists(url: string): Promise<boolean>;
};

export type LatestRelease = {
  /** Its tag without the `v`: what `app.getVersion()` says once installed. */
  version: string;
  /** The DMG for this Mac, `null` while the release has none (its installers
   *  are still being uploaded, or the macOS build failed). */
  downloadUrl: string | null;
};

/** The arches a DMG is built for (electron-builder.yml). */
const DMG_ARCHES = new Set(["arm64", "x64"]);

const TAG_PAGE = `${RELEASES_URL}/tag/`;

/** `X.Y.Z` as numbers, or `null` for anything else. */
function parts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether `candidate` is a later version than `current`; both `X.Y.Z`, as
 *  release-please tags them. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parts(candidate);
  const b = parts(current);
  if (a === null || b === null) {
    throw new Error(`cannot compare the versions ${candidate} and ${current}`);
  }
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i]! > b[i]!;
  }
  return false;
}

/** The latest release, and its DMG for `arch` (`process.arch`). Throws when
 *  there is no latest release, or GitHub answers with something else. */
export async function latestMacRelease(probe: ReleaseProbe, arch: string): Promise<LatestRelease> {
  if (!DMG_ARCHES.has(arch)) throw new Error(`no DMG is built for ${arch}`);
  const location = await probe.redirectOf(`${RELEASES_URL}/latest`);
  if (location === null) throw new Error("GitHub named no latest release");
  if (!location.startsWith(TAG_PAGE)) {
    throw new Error(`the latest release redirected to ${location}, not a release's page`);
  }
  const tag = decodeURIComponent(location.slice(TAG_PAGE.length));
  const version = tag.replace(/^v/, "");
  if (parts(version) === null) throw new Error(`the latest release's tag ${tag} is not a version`);
  const dmg = `${RELEASES_URL}/download/${encodeURIComponent(tag)}/GING-${version}-${arch}.dmg`;
  return { version, downloadUrl: (await probe.exists(dmg)) ? dmg : null };
}
