/* The main window hidden while the app keeps running (#752): with GING's icon
 * in the macOS menu bar, closing the window only hides it, its Tabs, clones
 * and running gits kept, and whatever needs it shows it again. Electron's
 * window is handed in, so vitest covers this (ADR-0032). */

/** What closing the main window does: hides it only on macOS, with the menu
 *  bar icon there to bring it back, and never while the app is quitting —
 *  Cmd+Q, the menu's Quit, an update installing — which a window that stays
 *  would call off. */
export function closeAction({
  platform,
  menuBarIconOn,
  quitting
}: {
  platform: NodeJS.Platform;
  menuBarIconOn: boolean;
  quitting: boolean;
}): "hide" | "close" {
  return platform === "darwin" && menuBarIconOn && !quitting ? "hide" : "close";
}

/** What of Electron's `BrowserWindow` this uses. */
export type HideableWindow = {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
  isFullScreen(): boolean;
  setFullScreen(flag: boolean): void;
  restore(): void;
  show(): void;
  hide(): void;
  focus(): void;
  once(event: "leave-full-screen", listener: () => void): unknown;
};

export type MainWindowHiding = {
  /** The window's `close` event: hidden in place of closing, when
   *  `closeAction` says so. */
  onClose(event: { preventDefault(): void }): void;
  /** Closing the window hid it, and nothing has shown it since. */
  isHidden(): boolean;
  /** Show the window and focus it if closing it hid it; otherwise leave it as
   *  it is — behind another window, minimized, or hidden with the app. */
  showIfHidden(): void;
  /** Bring the window to the front, from wherever it is: hidden, minimized or
   *  behind another. */
  bringForward(): void;
};

export function createMainWindowHiding(
  window: HideableWindow,
  /** `closeAction` as things stand, asked at each close. */
  action: () => "hide" | "close"
): MainWindowHiding {
  /** Closing the window hid it, and nothing has shown it since. Kept here, not
   *  read off `isVisible()`: on macOS that is false for a minimized window and
   *  for a hidden app's too, neither of which is to be shown unasked. */
  let hidden = false;

  const bringForward = () => {
    if (window.isDestroyed()) return;
    hidden = false;
    if (window.isMinimized()) window.restore();
    // First: `focus()` does nothing to a hidden window on macOS.
    else if (!window.isVisible()) window.show();
    window.focus();
  };

  return {
    onClose: (event) => {
      if (action() === "close") return;
      event.preventDefault();
      hidden = true;
      if (!window.isFullScreen()) {
        window.hide();
        return;
      }
      // Hidden while full screen, it would leave its Space there, black. Not
      // hidden after all if it was asked for while leaving.
      window.once("leave-full-screen", () => {
        if (hidden) window.hide();
      });
      window.setFullScreen(false);
    },
    isHidden: () => hidden,
    showIfHidden: () => {
      if (hidden) bringForward();
    },
    bringForward
  };
}
