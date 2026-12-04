export const STATUS_MESSAGE_LIMIT = 2048;
export const STATUS_TITLE_LIMIT = 192;
export const STATUS_TEXT_LIMIT = STATUS_TITLE_LIMIT + 3 + STATUS_MESSAGE_LIMIT;

export function capStatusText(text: string, limit: number): string {
  const points = [...text];
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join('')}…`;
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
