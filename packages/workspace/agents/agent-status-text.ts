export const STATUS_MESSAGE_LIMIT = 2048;
export const STATUS_TITLE_LIMIT = 192;

export function capStatusText(text: string, limit: number): string {
  const points = [...text];
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join('')}…`;
}

/**
 * A title or status without the sign that agents turn in front of it while they work. Every turn would
 * otherwise be another name, saved here and sent to everyone who sees the agent.
 */
export function withoutMovingSign<T>(text: T): T | string {
  if (typeof text !== 'string') return text;
  return text.replace(/^\s*[\u2800-\u28ff\u25d0-\u25d3\u25f4-\u25f7✢✳✶✻✽]+(?:\s+|$)/u, '');
}

// See CON-97 §3.2.
export function cleanStatusText(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (/\p{Cc}/u.test(value)) return undefined;
  const text = value
    .replace(
      // biome-ignore lint/suspicious/noMisleadingCharacterClass: standalone variation selectors are intentionally removed
      /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff\u{e0000}-\u{e007f}]/gu,
      '',
    )
    .replace(/\s+/gu, ' ')
    .trim();
  return text ? capStatusText(text, limit) : undefined;
}
