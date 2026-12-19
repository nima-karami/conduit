export function selectScenes(
  wanted: string[],
  platform: NodeJS.Platform,
  standardScenes: string[],
): { scenes: string[]; links: string[]; withOffline: boolean };
export const MAC_APP_SCENES: string[];
export function selectMacAppScenes(
  wanted: string[],
  platform: NodeJS.Platform,
): { scenes: string[]; refused: string[] };
