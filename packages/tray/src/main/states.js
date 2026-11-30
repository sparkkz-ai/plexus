// The seven tray states and their menu status lines (ux/tray.md section 2).

export const STATES = Object.freeze({
  starting: "Starting",
  running: "Running",
  needsYou: "Needs you",
  stopped: "Stopped",
  crashed: "Crashed",
  notSignedIn: "Not signed in",
  upgradeNeeded: "Upgrade needed",
});

/** @typedef {typeof STATES[keyof typeof STATES]} TrayState */

/**
 * @param {TrayState} state
 * @param {{ version?: string, needsYou: number }} info
 */
export function statusLine(state, { version, needsYou }) {
  switch (state) {
    case STATES.starting:
      return "Starting Plexus…";
    case STATES.running:
      return `Plexus is running · v${version}`;
    case STATES.needsYou:
      return `Plexus is running · ${needsYou} need you`;
    case STATES.stopped:
      return "Plexus is stopped";
    case STATES.crashed:
      return "Plexus stopped unexpectedly";
    case STATES.notSignedIn:
      return "Plexus cannot find your sign-in. Run plexus init.";
    case STATES.upgradeNeeded:
      return "Plexus needs an upgrade. See the log.";
  }
  return "";
}
