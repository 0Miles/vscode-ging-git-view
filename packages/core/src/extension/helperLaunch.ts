/**
 * How git's helpers — the askpass and the sequence editor — start the host's
 * own executable. git runs a helper's shell script (`askpass.sh`,
 * `sequenceEditor.sh`), which starts `process.execPath` with the helper's
 * bundled script and git's arguments; what else that start needs is the
 * host's to say, in the variables `helperLaunchEnv` gives.
 *
 * - `runAsNode` (VS Code): the executable runs the script as Node, through
 *   `ELECTRON_RUN_AS_NODE`.
 * - `app` (the desktop app, whose RunAsNode fuse is off: ADR-0039): the
 *   executable starts the app itself, which finds the helper's script among
 *   its arguments and runs that helper in its main process. `switches` go
 *   first, as Electron's own (the app's `--no-sandbox`, which a helper needs
 *   wherever the app did); `appPath`, an unpackaged build's app (what
 *   `electron <app>` names), goes before the helper's script.
 */
export type HelperLaunch =
  | { kind: "runAsNode" }
  | { kind: "app"; switches: readonly string[]; appPath: string | null };

/** What a host that says nothing gets: VS Code's way. */
export const RUN_AS_NODE: HelperLaunch = { kind: "runAsNode" };

/** The variables the helper scripts read for `launch`, beside the ones that
 *  name the executable and the script. */
export type HelperLaunchEnvironment = {
  ELECTRON_RUN_AS_NODE?: string;
  /** Electron's switches, space-separated: the scripts split them. None
   *  holds a space or a glob character. */
  GING_HELPER_SWITCHES?: string;
  /** The app's path, one argument. */
  GING_HELPER_APP?: string;
};

/**
 * `launch` as the helper scripts read it. Both of the app's variables are
 * always set, empty when there is nothing to pass, so a value the host was
 * started with never reaches a helper; the scripts take an empty one as none.
 * VS Code's way empties them too: a VS Code started from the desktop app's
 * git (a mergetool) inherits the desktop's, and its helper, run as Node,
 * would take the desktop's `--no-sandbox` or app path for its own.
 */
export function helperLaunchEnv(launch: HelperLaunch): HelperLaunchEnvironment {
  if (launch.kind === "runAsNode") {
    return { ELECTRON_RUN_AS_NODE: "1", GING_HELPER_SWITCHES: "", GING_HELPER_APP: "" };
  }
  return {
    GING_HELPER_SWITCHES: launch.switches.join(" "),
    GING_HELPER_APP: launch.appPath ?? ""
  };
}
