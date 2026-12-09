import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

// The env `activate` hands to git (#571). The askpass server's bind fails
// after `listen` has returned (#532); a git client built before that outcome
// keeps the helper env for good, so the no-op fallback would never reach it.
// Every way `activate` hands an env to git is recorded here: the client
// factory (the graph panel's client, and each `repoGitClients` client), the
// fetch and push `networkGit`, the Stash view and inline blame.

/** Anything asked of it is another of it, callable and constructible: enough
 *  for `extension.ts` to load and `activate` to run through. */
const anything = vi.hoisted(() => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping
  const make = (): unknown =>
    new Proxy(function () {}, {
      get: (_target, prop) =>
        prop === "then" ? undefined : prop === Symbol.toPrimitive ? () => "" : make(),
      apply: () => make(),
      construct: () => make() as object
    });
  return make;
});
vi.mock("vscode", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => (prop === "then" ? undefined : anything()),
      has: () => true
    }
  );
});

// Pinned, so the test knows where the server's handle goes.
vi.mock("@ging/core/backend/utils/nonce", () => ({ getNonce: () => "pinned" }));

/** The envs, as git would get them, by the way they were handed over. */
const handed = vi.hoisted(() => [] as { by: string; env: () => NodeJS.ProcessEnv | undefined }[]);

vi.mock("@ging/core/backend/gitClient", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ging/core/backend/gitClient")>();
  return {
    ...real,
    gitClientFactory: (...args: Parameters<typeof real.gitClientFactory>) => {
      handed.push({ by: "gitClientFactory", env: () => args[3] });
      return real.gitClientFactory(...args);
    }
  };
});
vi.mock("@ging/core/extension/repoGitClients", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ging/core/extension/repoGitClients")>();
  return {
    ...real,
    createRepoGitClients: (deps: Parameters<typeof real.createRepoGitClients>[0]) => {
      handed.push({ by: "repoGitClients", env: () => deps.gitEnv });
      const clients = real.createRepoGitClients(deps);
      // A client of its own, as a side-view read would make.
      clients.gitClientFor(null);
      return clients;
    }
  };
});
vi.mock("@ging/vscode/hostShutdown", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ging/vscode/hostShutdown")>();
  return {
    ...real,
    createShutDownFetching: (deps: Parameters<typeof real.createShutDownFetching>[0]) => {
      handed.push({ by: "networkGit", env: () => deps.networkGit?.gitEnv });
      return real.createShutDownFetching(deps);
    }
  };
});
vi.mock("@ging/vscode/extension/stashView", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ging/vscode/extension/stashView")>();
  return {
    ...real,
    createStashView: (deps: Parameters<typeof real.createStashView>[0]) => {
      handed.push({ by: "stashView", env: () => deps.git.gitEnv?.() });
      return real.createStashView(deps);
    }
  };
});
vi.mock("@ging/vscode/extension/blameController", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ging/vscode/extension/blameController")>();
  return {
    ...real,
    createBlameController: (deps: Parameters<typeof real.createBlameController>[0]) => {
      handed.push({ by: "blame", env: () => deps.gitEnv() });
      return real.createBlameController(deps);
    }
  };
});

const unix = process.platform !== "win32";
/** Where `activate` ships the helpers: beside its bundle. */
const helperDir = path.resolve(__dirname, "../../src");

afterEach(() => {
  handed.length = 0;
});

/** Runs `activate` with the askpass server's handle under a folder `arrange`
 *  has set up, and gives each env it handed to git, read after it returned. */
async function activateIn(
  arrange: (handle: string) => void
): Promise<{ by: string; env: NodeJS.ProcessEnv | undefined }[]> {
  const dir = fs.mkdtempSync("/tmp/ging-activate-");
  const handle = path.join(dir, "ging-git-view-askpass-pinned.sock");
  arrange(handle);
  vi.stubEnv("XDG_RUNTIME_DIR", dir);
  const subscriptions: { dispose(): unknown }[] = [];
  onTestFinished(async () => {
    for (const s of subscriptions) {
      try {
        s.dispose();
      } catch {
        // A proxy's dispose, or one already gone.
      }
    }
    const { deactivate } = await import("@ging/vscode/extension");
    await deactivate();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const context = new Proxy(
    {
      subscriptions,
      extensionPath: path.resolve(__dirname, "../.."),
      globalStoragePath: path.join(dir, "storage")
    },
    {
      get: (target, prop) =>
        prop in target
          ? target[prop as keyof typeof target]
          : prop === "then"
            ? undefined
            : anything()
    }
  );
  const { activate } = await import("@ging/vscode/extension");
  await activate(context as never);
  return handed.map(({ by, env }) => ({ by, env: env() }));
}

describe.skipIf(!unix)("the env activate hands to git", () => {
  const ways = ["gitClientFactory", "repoGitClients", "networkGit", "stashView", "blame"];

  it("is the no-op fallback when the askpass server's bind has failed", async () => {
    // A file already at the handle's path: EADDRINUSE.
    const envs = await activateIn((handle) => fs.writeFileSync(handle, ""));
    expect(new Set(envs.map(({ by }) => by))).toEqual(new Set(ways));
    for (const { by, env } of envs) {
      expect({ by, GIT_ASKPASS: env?.GIT_ASKPASS }).toEqual({
        by,
        GIT_ASKPASS: path.join(helperDir, "askpass-empty.sh")
      });
      expect({ by, handle: env?.NEO_GIT_GRAPH_ASKPASS_HANDLE }).toEqual({ by, handle: undefined });
      expect({ by, ssh: env?.SSH_ASKPASS }).toEqual({ by, ssh: undefined });
    }
  });

  it("is GING's askpass, handle and all, when the bind has succeeded", async () => {
    let at = "";
    const envs = await activateIn((handle) => (at = handle));
    expect(new Set(envs.map(({ by }) => by))).toEqual(new Set(ways));
    for (const { by, env } of envs) {
      expect({ by, GIT_ASKPASS: env?.GIT_ASKPASS }).toEqual({
        by,
        GIT_ASKPASS: path.join(helperDir, "askpass.sh")
      });
      expect({ by, handle: env?.NEO_GIT_GRAPH_ASKPASS_HANDLE }).toEqual({ by, handle: at });
    }
  });
});
