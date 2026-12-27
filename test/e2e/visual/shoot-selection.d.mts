export function selectScenes(
  wanted: string[],
  platform: NodeJS.Platform,
  standardScenes: string[],
): string[];
export const MAC_APP_SCENES: string[];
export const LOADING_SCENES: string[];
export function selectMacAppScenes(
  wanted: string[],
  platform: NodeJS.Platform,
): { scenes: string[]; refused: string[] };
