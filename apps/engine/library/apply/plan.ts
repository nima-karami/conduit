import { createHash } from 'node:crypto';
import { parse } from 'smol-toml';
import { getPath, parseJsonConfig } from '../../conduit-mcp/install/json-config';
import { editSettings, ManagedConflict, type Setting, sameValue } from '../harness-settings';
import type { Journal, Owned } from '../materializer';

export type SettingsVersion = {
  read: (path: string) => string | undefined;
  commit: string;
  n: number;
  approvedBy: string;
};
export type Choice = { path: string; harness: 'claude' | 'codex'; choice: 'mine' | 'library' };
export function fingerprint(plan: Journal) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}
export function sensitive(items: Owned[]) {
  return items.filter((item) => {
    if (item.format === 'file') return true;
    if (!('path' in item)) return false;
    return (
      item.path.length !== 1 ||
      item.list ||
      item.path[0] !== 'theme' ||
      typeof item.value !== 'string'
    );
  });
}
export function changedRisk(old: Owned[], next: Owned[]) {
  return sensitive(next).some(
    (item) => !sensitive(old).some((previous) => sameValue(item, previous)),
  );
}
// A resolution still preserves settings outside the managed keys.
export function resolveText(
  raw: string | null,
  old: Owned[],
  next: Owned[],
  begin: string,
  end: string,
) {
  const head = next[0] ?? old[0];
  if (head.format === 'file') return next[0] && 'text' in next[0] ? next[0].text : null;
  if (head.format === 'block') {
    const text = raw ?? '';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const replacement =
      next[0] && 'text' in next[0]
        ? [begin, next[0].text.replace(/\r?\n/g, eol), end].join(eol)
        : '';
    const start = text.indexOf(begin),
      last = text.indexOf(end);
    if (start === -1 && last === -1) return replacement ? `${text}${eol}${replacement}${eol}` : raw;
    if (
      start < 0 ||
      last < start ||
      start !== text.lastIndexOf(begin) ||
      last !== text.lastIndexOf(end)
    )
      throw new ManagedConflict();
    return text.slice(0, start) + replacement + text.slice(last + end.length);
  }
  const doc = head.format === 'json' ? parseJsonConfig(raw ?? '') : parse(raw ?? '');
  const actual: Setting[] = [];
  for (const item of [...old, ...next]) {
    if (!('path' in item)) throw new ManagedConflict();
    const value = getPath(doc, item.path);
    if (value === undefined) continue;
    if (item.list) {
      if (
        Array.isArray(value) &&
        value.some((v) => sameValue(v, item.value)) &&
        !actual.some((a) => sameValue(a, item))
      )
        actual.push(item);
    } else if (!actual.some((a) => sameValue(a.path, item.path))) actual.push({ ...item, value });
  }
  return editSettings(
    head.format,
    raw,
    actual,
    next.filter((item) => 'path' in item),
  );
}
