import * as fs from 'node:fs';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import {
  LIBRARY_LIMITS,
  type LibrarySource,
  type SearchArgs,
  type SearchHit,
  type SearchResult,
} from '@conduit/workspace/contracts/library';
import { formatLibraryPath } from '@conduit/workspace/library/library-path';
import { openConfined, readPrefix } from './confine';
import { type SourceIndex, sourceAccess } from './source-index';

interface SearchSource {
  name: string;
  source: LibrarySource;
  index?: SourceIndex;
}

const skillPath = (rel: string) => (rel ? `${rel}/SKILL.md` : 'SKILL.md');

function snippet(text: string, match: number): string {
  const start = Math.max(0, match - 20);
  return text.slice(start, start + LIBRARY_LIMITS.snippetChars);
}

async function contentHits(
  fd: number,
  size: number,
  hit: SearchHit,
  query: string,
  hits: SearchHit[],
  expired: () => boolean,
) {
  if (readPrefix(fd, LIBRARY_LIMITS.binarySniffBytes).includes(0)) return;
  const buffer = Buffer.alloc(64 * 1024);
  const decoder = new TextDecoder();
  let position = 0;
  let line = 1;
  let tail = '';
  let match: string | undefined;
  while (position < size && hits.length < LIBRARY_LIMITS.searchHits && !expired()) {
    const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - position), position);
    if (!count) break;
    position += count;
    const parts = decoder
      .decode(buffer.subarray(0, count), { stream: position < size })
      .split('\n');
    for (let i = 0; i < parts.length && hits.length < LIBRARY_LIMITS.searchHits; i++) {
      const text = tail + parts[i];
      const index = match === undefined ? text.toLowerCase().indexOf(query) : -1;
      if (index >= 0) match = snippet(text, index);
      if (i < parts.length - 1) {
        if (match !== undefined) hits.push({ ...hit, line, snippet: match.trimEnd() });
        line++;
        match = undefined;
        tail = '';
      } else {
        tail = text.slice(-LIBRARY_LIMITS.snippetChars);
      }
    }
    if (position < size) await yieldTurn();
  }
  if (match !== undefined && hits.length < LIBRARY_LIMITS.searchHits) {
    hits.push({ ...hit, line, snippet: match.trimEnd() });
  }
}

export async function searchIndexes(
  sources: SearchSource[],
  args: SearchArgs,
  now: () => number,
  privateRoot?: string,
  stopSignal?: AbortSignal,
): Promise<SearchResult> {
  const started = now();
  const timeout = AbortSignal.timeout(LIBRARY_LIMITS.searchMs);
  const signal = stopSignal ? AbortSignal.any([timeout, stopSignal]) : timeout;
  const expired = () => signal.aborted || now() - started >= LIBRARY_LIMITS.searchMs;
  const query = args.query.toLowerCase();
  let partial = sources.some(
    ({ index }) => !index || index.status.capped || index.status.state === 'indexing',
  );
  const ranked = sources.flatMap(({ name, source, index }) => {
    const access = sourceAccess(source, privateRoot, signal);
    return [...(index?.entries.values() ?? [])]
      .filter((entry) => !args.kind || args.kind === entry.kind)
      .flatMap((entry) => {
        const displayPath = formatLibraryPath(
          name,
          source.name,
          entry.kind === 'skill' ? skillPath(entry.rel) : entry.rel,
        );
        const meta = [entry.name, entry.description].find((value) =>
          value?.toLowerCase().includes(query),
        );
        const rank =
          entry.kind === 'skill' && meta ? 0 : displayPath.toLowerCase().includes(query) ? 1 : 2;
        if (rank === 2 && (entry.kind === 'folder' || entry.kind === 'skill')) return [];
        const text = rank === 0 && meta ? meta : displayPath;
        return [
          {
            entry,
            access,
            rank,
            hit: {
              path: displayPath,
              kind: entry.kind,
              name: entry.name,
              snippet: snippet(text, text.toLowerCase().indexOf(query)),
            },
          },
        ];
      });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.hit.path.localeCompare(b.hit.path, 'en'));
  const hits: SearchHit[] = [];
  const matchedPaths = new Set<string>();
  for (
    let start = 0;
    start < ranked.length && hits.length < LIBRARY_LIMITS.searchHits;
    start += 128
  ) {
    await yieldTurn();
    if (expired()) break;
    const batch = ranked.slice(start, start + 128);
    const checks = new Map<(typeof batch)[number]['access'], string[]>();
    for (const { access, entry } of batch) {
      const rels = checks.get(access) ?? [];
      rels.push(entry.rel);
      if (entry.kind === 'skill') rels.push(skillPath(entry.rel));
      checks.set(access, rels);
    }
    const verified = new Map(
      await Promise.all(
        [...checks].map(async ([access, rels]) => {
          const results = await access.checkMany(rels);
          return [access, new Map(rels.map((rel, i) => [rel, results[i]]))] as const;
        }),
      ),
    );
    for (const { entry, access, rank, hit } of batch) {
      if (expired() || hits.length >= LIBRARY_LIMITS.searchHits) break;
      if (matchedPaths.has(hit.path)) continue;
      const files = verified.get(access);
      const checked = files?.get(entry.rel);
      if (!checked?.ok || (entry.kind === 'skill' && !files?.get(skillPath(entry.rel))?.ok))
        continue;
      if (rank < 2) {
        hits.push(hit);
        matchedPaths.add(hit.path);
        continue;
      }
      const opened = openConfined(checked);
      if (!opened.ok) continue;
      try {
        await contentHits(opened.fd, opened.stat.size, hit, query, hits, expired);
      } catch {
        partial = true;
      } finally {
        fs.closeSync(opened.fd);
      }
    }
  }
  return { hits, partial: partial || expired() };
}
