import { describe, expect, it, vi } from "vitest";

import { isNewer, latestMacRelease, type ReleaseProbe } from "@ging/desktop/macRelease";

// The mac app's look at the latest release (ADR-0040), over a fake network:
// the tag `releases/latest` redirects to, and whether that release has the
// DMG for this Mac.

const RELEASES = "https://github.com/0Miles/vscode-ging-git-view/releases";

/** A network on which `releases/latest` redirects to `location`, and the DMGs
 *  in `dmgs` are there. */
function probe(location: string | null, dmgs: string[] = []) {
  return {
    redirectOf: vi.fn(async (_url: string) => location),
    exists: vi.fn(async (url: string) => dmgs.includes(url))
  } satisfies ReleaseProbe;
}

describe("isNewer", () => {
  it.each([
    ["0.12.0", "0.11.0", true],
    ["0.11.1", "0.11.0", true],
    ["1.0.0", "0.99.99", true],
    ["0.10.0", "0.9.0", true],
    ["0.11.0", "0.11.0", false],
    ["0.11.0", "0.12.0", false],
    // An unreleased build is 0.0.0: everything is newer.
    ["0.11.0", "0.0.0", true]
  ])("%s over %s: %s", (candidate, current, newer) => {
    expect(isNewer(candidate, current)).toBe(newer);
  });

  it("will not compare what is not X.Y.Z", () => {
    expect(() => isNewer("0.12.0-beta.1", "0.11.0")).toThrow(/cannot compare/);
  });
});

describe("latestMacRelease", () => {
  it("reads the version off the tag the latest release redirects to, and finds its DMG", async () => {
    const dmg = `${RELEASES}/download/v0.12.0/GING-0.12.0-arm64.dmg`;
    const network = probe(`${RELEASES}/tag/v0.12.0`, [dmg]);
    await expect(latestMacRelease(network, "arm64")).resolves.toEqual({
      version: "0.12.0",
      downloadUrl: dmg
    });
    expect(network.redirectOf).toHaveBeenCalledWith(`${RELEASES}/latest`);
    expect(network.exists).toHaveBeenCalledWith(dmg);
  });

  it("asks for the DMG of the Mac's own arch", async () => {
    const dmg = `${RELEASES}/download/v0.12.0/GING-0.12.0-x64.dmg`;
    await expect(latestMacRelease(probe(`${RELEASES}/tag/v0.12.0`, [dmg]), "x64")).resolves.toEqual(
      { version: "0.12.0", downloadUrl: dmg }
    );
  });

  it("has no download while the release has no DMG for this Mac", async () => {
    await expect(latestMacRelease(probe(`${RELEASES}/tag/v0.12.0`), "arm64")).resolves.toEqual({
      version: "0.12.0",
      downloadUrl: null
    });
  });

  it.each([
    [null, /no latest release/],
    ["https://github.com/login", /not a release's page/],
    [`${RELEASES}/tag/nightly`, /is not a version/]
  ])("fails when releases/latest redirects to %s", async (location, error) => {
    const network = probe(location);
    await expect(latestMacRelease(network, "arm64")).rejects.toThrow(error);
    expect(network.exists).not.toHaveBeenCalled();
  });

  it("goes on no network for an arch no DMG is built for", async () => {
    const network = probe(`${RELEASES}/tag/v0.12.0`);
    await expect(latestMacRelease(network, "ia32")).rejects.toThrow(/no DMG is built for ia32/);
    expect(network.redirectOf).not.toHaveBeenCalled();
  });
});
