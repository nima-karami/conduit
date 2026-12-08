export function selectScenes(
  wanted: string[],
  platform: NodeJS.Platform,
  standardScenes: string[],
): { scenes: string[]; links: string[]; withOffline: boolean };
