export type Rec = Record<string, unknown>;

// Control characters are refused: these strings reach the other machine's UI and its logs.
const PRINTABLE = /^[^\p{Cc}]*$/u;
export const CALL_ID_MAX = 64;
export const FS_SESSION_ID_MAX = 64;

export const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): v is string => typeof v === 'string';
export const bool = (v: unknown): v is boolean => typeof v === 'boolean';
export const oneOf = <T extends string>(v: unknown, values: readonly T[]): v is T =>
  typeof v === 'string' && (values as readonly string[]).includes(v);
export const nullable = (v: unknown, check: (x: unknown) => boolean): boolean =>
  v === null || check(v);
export const arrayOf = (v: unknown, check: (x: unknown) => boolean): boolean =>
  Array.isArray(v) && v.every(check);

/** Exactly the required keys, plus any of the optional ones, and nothing else. */
export function hasKeys(
  v: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): v is Rec {
  if (!isRec(v)) return false;
  const keys = Object.keys(v);
  return (
    required.every((k) => keys.includes(k)) &&
    keys.every((k) => required.includes(k) || optional.includes(k))
  );
}

export const optional = (v: Rec, key: string, check: (value: unknown) => boolean): boolean =>
  !Object.hasOwn(v, key) || check(v[key]);
export const isPrintableCapped = (v: unknown, max: number): boolean =>
  str(v) && v.length >= 1 && v.length <= max && PRINTABLE.test(v);

// One rule for every session id that crosses a link, so a lane-local check can't drift from it.
export const isWireSessionId = (v: unknown): v is string => isPrintableCapped(v, FS_SESSION_ID_MAX);

export const isCallId = (v: unknown): boolean => isPrintableCapped(v, CALL_ID_MAX);
