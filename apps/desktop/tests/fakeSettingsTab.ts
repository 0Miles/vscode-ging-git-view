import type { SettingsTabHost, SettingsTabPage } from "@ging/desktop/settingsTab";

/** A page the settings' Tab showed, and what it was sent, in order. */
type FakeSettingsPage = { page: SettingsTabPage; sent: unknown[] };

/**
 * The settings host `make` makes, over a Tab that opens, comes forward and
 * closes as `TabWindow.openSettings` has it, with no Electron (ADR-0032).
 */
export function withSettingsTab(make: (openTab: () => void) => SettingsTabHost) {
  /** Every page there was, a Tab opened after another closed having its own. */
  const pages: FakeSettingsPage[] = [];
  let open: FakeSettingsPage | null = null;
  let broughtForward = 0;
  const settings: SettingsTabHost = make(() => {
    broughtForward++;
    if (open !== null) return;
    const sent: unknown[] = [];
    open = { page: settings.page((message) => sent.push(message)), sent };
    pages.push(open);
  });
  return {
    settings,
    pages,
    /** How often the Tab was opened or brought forward. */
    broughtForward: () => broughtForward,
    /** The user closes the Tab. */
    close: () => {
      open?.page.dispose();
      open = null;
    }
  };
}
