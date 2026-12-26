import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'smol-toml';
import {
  deletePath,
  getPath,
  type JsonObject,
  parseJsonConfig,
  serializeJsonConfig,
  setPath,
} from '../conduit-mcp/install/json-config';
import {
  readCodexConduit,
  spliceConduitTable,
  spliceRepairedTable,
} from '../conduit-mcp/install/toml-config';

export type Setting = { path: string[]; value: unknown; list: boolean };

export class ManagedConflict extends Error {}

export function sameValue(left: unknown, right: unknown): boolean {
  if (isDeepStrictEqual(left, right)) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object')
    return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (left instanceof Date || right instanceof Date) return false;
  const entries = Object.entries(left);
  return (
    entries.length === Object.keys(right).length &&
    entries.every(
      ([key, value]) => Object.hasOwn(right, key) && sameValue(value, Reflect.get(right, key)),
    )
  );
}

function editValue(
  doc: JsonObject,
  setting: Setting,
  replace: Setting | undefined,
  removing: boolean,
): JsonObject {
  const { path, value, list } = setting;
  const current = getPath(doc, path);
  if (!list) {
    if (removing ? !sameValue(current, value) : current !== undefined) throw new ManagedConflict();
    return replace ? setPath(doc, path, replace.value) : deletePath(doc, path);
  }
  if (current !== undefined && !Array.isArray(current)) throw new ManagedConflict();
  const values: unknown[] = current ?? [];
  const matches = values.filter((item) => sameValue(item, value)).length;
  if (removing ? matches !== 1 : matches !== 0) throw new ManagedConflict();
  return setPath(
    doc,
    path,
    removing ? values.filter((item) => !sameValue(item, value)) : [...values, value],
  );
}

function editDocument(doc: JsonObject, previous: Setting[], desired: Setting[]): JsonObject {
  const retained = new Set<Setting>();
  let result = doc;
  for (const old of previous) {
    const next = desired.find(
      (item) =>
        item.list === old.list &&
        sameValue(item.path, old.path) &&
        (!item.list || sameValue(item.value, old.value)),
    );
    if (next) retained.add(next);
    if (old.list && next) {
      const current = getPath(result, old.path);
      if (
        !Array.isArray(current) ||
        current.filter((item) => sameValue(item, old.value)).length !== 1
      ) {
        throw new ManagedConflict();
      }
      continue;
    }
    result = editValue(result, old, next, true);
  }
  for (const next of desired) {
    if (!retained.has(next)) result = editValue(result, next, next, false);
  }
  return result;
}

function tomlValue(value: unknown): string {
  if (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  ) {
    return (
      '{ ' +
      Object.entries(value)
        .map(([key, item]) => `${JSON.stringify(key)} = ${tomlValue(item)}`)
        .join(', ') +
      ' }'
    );
  }
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`;
  return stringify({ value }).trimEnd().slice('value = '.length);
}

function insertNewToml(text: string, branch: string, value: unknown, eol: string): string {
  return value === undefined
    ? text
    : `${JSON.stringify(branch)} = ${tomlValue(value)}${eol}${text}`;
}

function isAssignment(line: string, branch: string): boolean {
  const key = line.trimStart();
  return [branch, JSON.stringify(branch), `'${branch}'`].some(
    (form) => key.startsWith(form) && /^\s*[.=]/.test(key.slice(form.length)),
  );
}

function isSection(line: string, branch: string): boolean {
  const header = /^\s*\[\[?\s*(.*)/.exec(line)?.[1];
  return (
    header !== undefined &&
    [branch, JSON.stringify(branch), `'${branch}'`].some(
      (form) => header.startsWith(form) && /^\s*[.\]]/.test(header.slice(form.length)),
    )
  );
}

function equalToml(text: string, expected: JsonObject): boolean {
  try {
    return sameValue(parse(text), expected);
  } catch {
    return false;
  }
}

function editTomlBranch(
  text: string,
  branch: string,
  before: JsonObject,
  after: JsonObject,
): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const changed = after[branch];
  const remainder = deletePath(before, [branch]);
  if (!Object.hasOwn(before, branch)) {
    const output = insertNewToml(text, branch, changed, eol);
    if (equalToml(output, after)) return output;
    throw new ManagedConflict();
  }
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const kept: string[] = [];
  let inTable = false;
  for (let at = 0; at < lines.length; ) {
    const line = lines[at];
    const section = /^\s*\[\[?\s*[\w"'\]-]/.test(line);
    if (isSection(line, branch)) {
      let end = at + 1;
      while (end < lines.length && !/^\s*\[\[?\s*[\w"'\]-]/.test(lines[end])) end++;
      while (end > at + 1 && /^\s*(?:#.*)?$/.test(lines[end - 1])) end--;
      at = end;
      inTable = true;
    } else if (!inTable && isAssignment(line, branch)) {
      let end = at + 1;
      while (end <= lines.length && !containsOnlyTomlBranch(lines.slice(at, end).join(''), branch))
        end++;
      if (end > lines.length) throw new ManagedConflict();
      at = end;
    } else {
      inTable ||= section;
      kept.push(line);
      at++;
    }
  }
  const rest = kept.join('');
  const output = insertNewToml(rest, branch, changed, eol);
  // As in the native MCP installer, parse both sides of the splice to guard other settings.
  if (!equalToml(rest, remainder) || !equalToml(output, after)) throw new ManagedConflict();
  return output;
}

function containsOnlyTomlBranch(text: string, branch: string): boolean {
  try {
    return Object.keys(parse(text)).every((key) => key === branch);
  } catch {
    return false;
  }
}

function editToml(text: string, previous: Setting[], desired: Setting[]): string {
  const before = parse(text);
  const after = editDocument(before, previous, desired);
  if (sameValue(before, after)) return text;

  const touched = [...previous, ...desired];
  if (touched.every(({ path }) => sameValue(path, ['mcp_servers', 'conduit']))) {
    const entry = getPath(after, ['mcp_servers', 'conduit']);
    if (entry === undefined) return spliceConduitTable(text, null);
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      if (sameValue(readCodexConduit(text), entry)) return text;
      return spliceRepairedTable(text, entry as JsonObject);
    }
    throw new ManagedConflict();
  }
  let output = text;
  for (const branch of new Set(touched.map(({ path }) => path[0]))) {
    const current = parse(output);
    if (sameValue(current[branch], after[branch])) continue;
    const updated = Object.hasOwn(after, branch)
      ? setPath(current, [branch], after[branch])
      : deletePath(current, [branch]);
    output = editTomlBranch(output, branch, current, updated);
  }
  return output;
}

export function editSettings(
  format: 'json' | 'toml',
  raw: string | null,
  previous: Setting[],
  desired: Setting[],
): string | null {
  const bom = raw?.startsWith('\uFEFF') ?? false;
  const text = (bom ? raw?.slice(1) : raw) ?? '';
  if (format === 'toml') {
    const next = editToml(text, previous, desired);
    return next === text ? raw : (bom ? '\uFEFF' : '') + next;
  }
  const before = parseJsonConfig(text);
  const after = editDocument(before, previous, desired);
  if (sameValue(before, after)) return raw;
  const output = serializeJsonConfig(after);
  return (
    (bom ? '\uFEFF' : '') + (text.includes('\r\n') ? output.replace(/\r?\n/g, '\r\n') : output)
  );
}
