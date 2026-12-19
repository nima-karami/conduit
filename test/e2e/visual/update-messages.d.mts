export function updateMessages(
  platform: NodeJS.Platform,
): Record<'unsupported' | 'refused' | 'offline' | 'installFailed', string>;
