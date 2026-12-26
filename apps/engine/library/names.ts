import { randomBytes } from 'node:crypto';
import { LIBRARY_LIMITS } from '@conduit/workspace/contracts/library';
import { validRelative } from '@conduit/workspace/library/library-path';

export function validateName(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.trim().length > 0 &&
    name.length <= LIBRARY_LIMITS.nameMax &&
    !name.startsWith('.') &&
    !name.includes('/') &&
    validRelative(name)
  );
}

export function uniqueSourceName(base: string, names: readonly string[]): string {
  const used = new Set(names.map((name) => name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = base.slice(0, LIBRARY_LIMITS.nameMax - suffix.length) + suffix;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

export const newCollectionId = (): string => `c-${randomBytes(4).toString('hex')}`;
export const newSourceId = (): string => `s-${randomBytes(4).toString('hex')}`;
