// User-facing strings about another machine outside its dashboard page: one place for the future
// i18n seam, in SIDEBAR_STR's style.

export const MACHINES_STR = {
  sizedFor: (name: string) => `Sized for ${name}`,
  sizedForOther: 'Sized for another window',
  useThisSize: 'Use this size',
  machineReconnected: (name: string) => `${name} reconnected`,
  paneOffline: (name: string) => `${name} is offline`,
  memory: (used: string, total: string) => `${used} / ${total} GB`,
};
