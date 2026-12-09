import type { HostLogger } from "@ging/core/host/ports";

import { forwardedCommandLine, type LaunchCommandLine, relaunchArgs } from "./launchArgs";
import type { LaunchRuntime } from "./launchArgs";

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
   *  resolves `true` once a live window took it. */
  open(data: unknown): Promise<boolean>;
};

/**
 * The launches that come after this one (#386, #539): what a later launch
 * forwarded through the single-instance lock is opened in the window. Once the
 * app is quitting the window is gone but the lock is still this process's, so
 * each would come to nothing: it is started again once this process has gone.
 */
export function handleLaterLaunches({
  app,
  runtime,
  logger,
  open
}: LaterLaunchesOptions): LaterLaunches {
  let quitting = false;
  let ended = false;
  const owed: (LaunchCommandLine | null)[] = [];
  const relaunch = (commandLine: LaunchCommandLine | null) =>
    app.relaunch(commandLine === null ? undefined : { args: relaunchArgs(commandLine, runtime) });

  // The later launch's own command line, not the `argv` beside it: see LaunchCommandLine.
  app.on("second-instance", (_event, _argv, _workingDirectory, data) => {
    if (quitting) {
      const commandLine = forwardedCommandLine(data);
      // Not opened here, and the lock not let go early: the Tabs and the
      // recent list are written out during the wait, and a process started
      // before that would read the ones from before. Once the log is closed
      // they are, and the app is a moment from exiting.
      if (ended) {
        relaunch(commandLine);
      } else {
        logger.log("launch: came while quitting, starting again with it once quit");
        owed.push(commandLine);
      }
      return;
    }
    void open(data);
  });

  return {
    quitBegan: () => {
      quitting = true;
    },
    quitEnded: () => {
      ended = true;
      owed.forEach(relaunch);
    }
  };
}
