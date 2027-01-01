// Alert choices for this device (a shop owner may want sound on the phone but not on the shop's laptop)

export type AlertSettings = { sound: boolean; notify: boolean };

const KEY = "pagebot:alerts";
const DEFAULTS: AlertSettings = { sound: true, notify: true };

export function readAlertSettings(): AlertSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function writeAlertSettings(settings: AlertSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // storage blocked: the choice lasts until the page is reloaded
  }
}
