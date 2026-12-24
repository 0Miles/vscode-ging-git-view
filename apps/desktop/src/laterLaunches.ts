import type { HostLogger } from "@ging/core/host/ports";

import {
  forwardedCommandLine,
  type LaunchCommandLine,
  type LaunchRuntime,
  relaunchArgs,
  relaunchArgsNamingNoRepo
} from "./launchArgs";

/** What of Electron's `app` the later launches are taken from and started
 *  again with. */
export type LaunchingApp = {
  on(
    event: "second-instance",
    listener: (
      event: unknown,
      argv: string[],
      workingDirectory: string,
      additionalData: unknown
    ) => void
  ): unknown;
  on(event: "activate", listener: () => void): unknown;
  relaunch(options?: { args?: string[] }): void;
};

/** Where quitting is, as the app's `will-quit` tells it. */
export type LaterLaunches = {
  /** Quitting has begun: the window is gone, the lock still this process's. */
  quitBegan(): void;
  /** Everything is written out and the log closed: the app is about to exit.
   *  Each launch still owed is started again, once. */
  quitEnded(): void;
};

export type LaterLaunchesOptions = {
  app: LaunchingApp;
  runtime: LaunchRuntime;
  /** This process's own command line. */
  thisLaunch: LaunchCommandLine;
  logger: Pick<HostLogger, "log">;
  /** Open what a later launch forwarded, while the app is not quitting:
   *  resolves `false` when it came to nothing because the window has gone —
   *  also once a Tab it was asked of could not be placed for it
   *  (`tabTook`) — and `true` once it is dealt with. */
  open(data: unknown): Promise<boolean>;
  /** macOS's `activate` while the app is not quitting: a click on the Dock
   *  icon, say, which shows the window if it is hidden (#752). */
  activated(): void;
};

/**
 * What an open asked of the window's Tabs came to, for a launch (#595): `true`
 * once a Tab has it; `false` when it failed because the Tabs were disposed of
 * before it was placed — the window went as the app quit, while git was still
 * asked which repository it is — so the launch is still owed. Any other
 * failure is said through `failed`, and the launch is done with.
 */
export function tabTook(
  opening: Promise<unknown>,
  tabs: { disposed(): boolean },
  failed: (e: unknown) => void
): Promise<boolean> {
  return opening.then(
    () => true,
    (e: unknown) => {
      failed(e);
      return !tabs.disposed();
    }
  );
}

/** A launch the app owes: its command line, or `null` for one naming no
 *  repository — one that forwarded nothing readable, or macOS's `activate`. */
type Owed = { commandLine: LaunchCommandLine | null };

/**
 * The launches that come after this one (#386, #539, #595): what a later
 * launch forwarded through the single-instance lock is opened in the window.
 * Once the app is quitting the window is gone but the lock is still this
 * process's, so each would come to nothing: it is started again once this
 * process has gone. So is one that came before quitting began but was not yet
 * opened in a Tab — its folder still being checked, or the window gone — and,
 * on macOS, a launch of the running app (`open -a`, the Dock), which is no
 * second instance but an `activate`.
 *
 * Each is started again once. One with no command line of its own to go by is
 * started as a launch naming no repository, never on this process's command
 * line, which would open this one's repository again.
 */
export function handleLaterLaunches({
  app,
  runtime,
  thisLaunch,
  logger,
  open,
  activated
}: LaterLaunchesOptions): LaterLaunches {
  let quitting = false;
  let ended = false;
  /** The launches not yet opened, nor started again, in the order they came. */
  const owed = new Set<Owed>();
  const relaunch = ({ commandLine }: Owed) =>
    app.relaunch({
      args:
        commandLine === null
          ? relaunchArgsNamingNoRepo(thisLaunch, runtime)
          : relaunchArgs(commandLine, runtime)
    });
  /** A launch while quitting. Not opened here, and the lock not let go early:
   *  the Tabs and the recent list are written out during the wait, and a
   *  process started before that would read the ones from before. Once the
   *  log is closed they are, and the app is a moment from exiting. */
  const whileQuitting = (launch: Owed) => {
    if (ended) {
      relaunch(launch);
      return;
    }
    logger.log("launch: came while quitting, starting again with it once quit");
    owed.add(launch);
  };

  // The later launch's own command line, not the `argv` beside it: see LaunchCommandLine.
  app.on("second-instance", (_event, _argv, _workingDirectory, data) => {
    const launch: Owed = { commandLine: forwardedCommandLine(data) };
    if (quitting) {
      whileQuitting(launch);
      return;
    }
    // Owed until a live window has taken it: quitting may begin first.
    owed.add(launch);
    open(data).then(
      (taken) => {
        if (taken) owed.delete(launch);
      },
      (e: unknown) => {
        // Not owed: it failed of itself, and would fail again once started.
        logger.log(`launch: opening a later launch failed: ${String(e)}`);
        owed.delete(launch);
      }
    );
  });
  // While the app runs, its window is there for macOS to bring forward —
  // unless it is hidden, which macOS leaves to the app.
  app.on("activate", () => {
    if (quitting) whileQuitting({ commandLine: null });
    else activated();
  });

  return {
    quitBegan: () => {
      quitting = true;
      if (owed.size > 0) {
        logger.log("launch: not yet opened as quitting began, starting again with it once quit");
      }
    },
    quitEnded: () => {
      ended = true;
      const launches = [...owed];
      owed.clear();
      launches.forEach(relaunch);
    }
  };
}
