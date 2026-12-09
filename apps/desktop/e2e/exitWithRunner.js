/* Required by Electron before the app's own main (`electron -r <this> <app>`,
 * see launch.ts), in every E2E launch: the app goes when the process that
 * launched it — the Playwright worker — is gone, so a run that is killed
 * leaves no app behind.
 *
 * Playwright starts Electron in a process group of its own and stops it when
 * its worker is told to stop (SIGINT, SIGTERM, SIGHUP); a worker killed
 * outright (SIGKILL, a crash, the shell or agent that ran it torn down) stops
 * nothing, and the app lives on with launchd as its parent: idle, about half
 * a gigabyte and 150 open files each, its windows unseen (quietWindows.js),
 * until the machine restarts. A local run stopped again and again piles them
 * up.
 *
 * Test-side only, never part of the product. The app is asked to quit, as
 * when the user quits it — its quitting stops the gits it started (#450) —
 * and made to exit if that has not happened within QUIT_GRACE_MS.
 *
 * Outside Windows a process whose parent dies is handed to another, so the
 * parent's pid changing is the sign. On Windows Playwright starts Electron
 * through a shell, which outlives the worker; there nothing is noticed. */

const path = require("node:path");

const { app } = require("electron");

// Taken out of the command line as quietWindows.js takes itself out: the app
// would read this file's path for its own.
const required = process.argv.findIndex(
  (arg, i) =>
    (arg === "-r" || arg === "--require") &&
    i + 1 < process.argv.length &&
    path.resolve(process.argv[i + 1]) === __filename
);
if (required !== -1) process.argv.splice(required, 2);

/** How often to look whether the launcher is still there. */
const LOOK_EVERY_MS = 1_000;
/** How long the app may take to quit before it is made to exit: past the 5
 *  seconds its quitting waits for git (QUIT_WAITS_FOR_GIT_MS in main.ts). */
const QUIT_GRACE_MS = 10_000;

const launcher = process.ppid;

const launcherGone = () => {
  if (process.ppid !== launcher) return true;
  try {
    process.kill(launcher, 0);
    return false;
  } catch (e) {
    return e.code === "ESRCH";
  }
};

const look = setInterval(() => {
  if (!launcherGone()) return;
  clearInterval(look);
  // eslint-disable-next-line no-console -- in the app's own output, for whoever reads it
  console.log("E2E: the process that launched this app is gone; quitting");
  setTimeout(() => app.exit(1), QUIT_GRACE_MS);
  app.quit();
}, LOOK_EVERY_MS);
// The app's own life decides when it ends, not this look.
look.unref();
