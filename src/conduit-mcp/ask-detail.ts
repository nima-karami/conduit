import type { PolicyTarget } from './policy-types';
import type { ToolName } from './tool-policy';

export const ASK_DETAIL_MAX_BYTES = 4096;

const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u;
const encoder = new TextEncoder();
const stringEscapes = {
  '\\b': '\b',
  '\\f': '\f',
  '\\n': '\n',
  '\\r': '\r',
  '\\t': '\t',
};

export function isAskDetail(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ASK_DETAIL_MAX_BYTES &&
    encoder.encode(value).byteLength <= ASK_DETAIL_MAX_BYTES &&
    value.split('\n').every((line) => !UNSAFE_TEXT.test(line))
  );
}

function displayJson(input: unknown): string {
  const json = JSON.stringify(input, (_key, value: unknown) => {
    if (Array.isArray(value) || value === null || typeof value !== 'object') {
      if (
        value === undefined ||
        typeof value === 'function' ||
        typeof value === 'symbol' ||
        (typeof value === 'number' && !Number.isFinite(value))
      ) {
        throw new TypeError('Request details must be JSON values');
      }
      return value;
    }
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });

  // Preserve literal backslashes so text that spells an escape is distinguishable from the character.
  return json.replace(
    /\\[bfnrt\\"]|[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu,
    (token) => {
      const characters = Object.hasOwn(stringEscapes, token)
        ? stringEscapes[token as keyof typeof stringEscapes]
        : token;
      if (!UNSAFE_TEXT.test(characters)) return token;
      return characters
        .split('')
        .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
        .join('');
    },
  );
}

export function askDetail(
  tool: ToolName,
  args: unknown,
  targets: readonly PolicyTarget[],
  nameOf: (sessionId: string) => string | null,
): string | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  try {
    const lines = [`Tool: ${tool}`];
    for (const target of targets) {
      if (target.sessionId) {
        lines.push(`Session: ${displayJson(nameOf(target.sessionId) ?? target.sessionId)}`);
      }
      if (target.path) lines.push(`Path: ${displayJson(target.path)}`);
    }
    const entries = args as Record<string, unknown>;
    for (const key of Object.keys(entries).sort()) {
      const label = /^[a-z][a-z0-9_]*$/i.test(key) ? key : displayJson(key);
      lines.push(`${label}: ${displayJson(entries[key])}`);
    }
    const detail = lines.join('\n');
    return isAskDetail(detail) ? detail : null;
  } catch {
    return null;
  }
}
