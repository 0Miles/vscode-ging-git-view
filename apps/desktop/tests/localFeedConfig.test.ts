import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The update E2E's builds (#712, desktop-update-e2e.yml): electron-builder.yml
// as it is, but published to — and so updated from — a local generic server,
// at the version the build is for. The product's own configuration is not
// touched; this is the configuration file those two builds are given.

type Config = Record<string, unknown>;
type Feed = { url: string; version: string; output: string };

const configModule = createRequire(import.meta.url)(
  path.resolve(__dirname, "../smoke/localFeedConfig.js")
) as (() => Config) & {
  localFeedConfig(config: Config, feed: Feed): Config;
  fromEnv(env: NodeJS.ProcessEnv): Config;
};
const { localFeedConfig, fromEnv } = configModule;

const FEED: Feed = {
  url: "http://127.0.0.1:47123/",
  version: "0.0.1",
  output: "dist-update/0.0.1"
};

describe("localFeedConfig", () => {
  it("publishes to the local server alone, whatever the configuration published to", () => {
    const config = localFeedConfig(
      {
        appId: "tw.miles.ging",
        publish: { provider: "github", owner: "0Miles", repo: "vscode-ging-git-view" },
        win: { target: ["nsis"], publish: ["github"] },
        nsis: { oneClick: false, publish: { provider: "github", owner: "o", repo: "r" } },
        linux: { executableName: "ging", publish: null },
        appImage: { publish: "github" }
      },
      FEED
    );
    expect(config).toEqual({
      appId: "tw.miles.ging",
      publish: { provider: "generic", url: "http://127.0.0.1:47123/" },
      win: { target: ["nsis"] },
      nsis: { oneClick: false },
      linux: { executableName: "ging" },
      appImage: {},
      extraMetadata: { version: "0.0.1" },
      directories: { output: "dist-update/0.0.1" }
    });
  });

  it("keeps the configuration's other metadata and folders, the version and output its own", () => {
    const config = localFeedConfig(
      {
        extraMetadata: { name: "ging", version: "9.9.9" },
        directories: { output: "dist", buildResources: "build-resources" }
      },
      FEED
    );
    expect(config.extraMetadata).toEqual({ name: "ging", version: "0.0.1" });
    expect(config.directories).toEqual({
      output: "dist-update/0.0.1",
      buildResources: "build-resources"
    });
  });

  it("leaves the configuration it was given as it was", () => {
    const given = { publish: { provider: "github" }, win: { publish: "github" } };
    localFeedConfig(given, FEED);
    expect(given).toEqual({ publish: { provider: "github" }, win: { publish: "github" } });
  });

  it("refuses a feed that is not on this machine", () => {
    expect(() => localFeedConfig({}, { ...FEED, url: "https://example.com/" })).toThrow(
      /127\.0\.0\.1/
    );
  });
});

describe("the configuration file", () => {
  it("is read from the process's env when electron-builder calls it", () => {
    // electron-builder calls a configuration file's function with a request
    // of its own, not an env; this process has no GING_UPDATE_FEED.
    expect(process.env.GING_UPDATE_FEED).toBeUndefined();
    expect(() => configModule()).toThrow(/GING_UPDATE_FEED/);
  });

  const env = {
    GING_UPDATE_FEED: "http://127.0.0.1:47123/",
    GING_UPDATE_VERSION: "0.0.2",
    GING_UPDATE_OUTPUT: "dist-update/0.0.2"
  };

  it("is electron-builder.yml fed from GING_UPDATE_FEED, at GING_UPDATE_VERSION", () => {
    const config = fromEnv(env);
    expect(config.appId).toBe("tw.miles.ging");
    expect(config.productName).toBe("GING");
    expect(config.electronFuses).toEqual({
      runAsNode: false,
      enableNodeCliInspectArguments: false
    });
    expect(config.publish).toEqual({ provider: "generic", url: "http://127.0.0.1:47123/" });
    expect(config.extraMetadata).toMatchObject({ name: "ging", version: "0.0.2" });
    expect(config.directories).toMatchObject({ output: "dist-update/0.0.2" });
  });

  it("names what is missing", () => {
    expect(() => fromEnv({ ...env, GING_UPDATE_VERSION: "" })).toThrow(/GING_UPDATE_VERSION/);
    expect(() => fromEnv({ ...env, GING_UPDATE_FEED: undefined })).toThrow(/GING_UPDATE_FEED/);
  });
});
