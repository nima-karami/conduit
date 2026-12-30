import { basename } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { waitingIn } from '../workbench/place-new';
import {
  buildMatcher,
  type ContentSearchDeps,
  type Dirent,
  globMatcher,
  isStaleResponse,
  literalMatcher,
  noResultsMessage,
  parseGlobs,
  pathPasses,
  scanText,
  searchContent,
  searchContentAsync,
} from './content-search';

function cols(text: string, line: string): number[] {
  const built = buildMatcher({ text });
  if ('error' in built) throw new Error(built.error);
  return built.match(line).map((h) => h.col);
}

describe('buildMatcher — literal mode', () => {
  it('finds all literal occurrences (0-based columns)', () => {
    expect(cols('ab', 'ab x ab y ab')).toEqual([0, 5, 10]);
  });

  it('is case-insensitive by default', () => {
    const built = buildMatcher({ text: 'foo' });
    if ('error' in built) throw new Error(built.error);
    expect(built.match('FOO Foo foo').map((h) => h.col)).toEqual([0, 4, 8]);
  });

  it('honours matchCase', () => {
    const built = buildMatcher({ text: 'foo', matchCase: true });
    if ('error' in built) throw new Error(built.error);
    expect(built.match('FOO Foo foo').map((h) => h.col)).toEqual([8]);
  });

  it('treats regex metacharacters as literal text', () => {
    // The '.' must match a literal dot, not any char.
    expect(cols('a.b', 'a.b axb a.b')).toEqual([0, 8]);
  });
});

describe('buildMatcher — whole-word mode', () => {
  it('matches only at ASCII word boundaries', () => {
    const built = buildMatcher({ text: 'cat', wholeWord: true });
    if ('error' in built) throw new Error(built.error);
    // "category" and "scatter" must not match; standalone "cat" must.
    expect(built.match('cat category scatter cat.').map((h) => h.col)).toEqual([0, 21]);
  });
});

describe('buildMatcher — regex mode', () => {
  it('compiles a user regex', () => {
    const built = buildMatcher({ text: 'a\\d+', regex: true });
    if ('error' in built) throw new Error(built.error);
    expect(built.match('a12 b a3').map((h) => h.col)).toEqual([0, 6]);
  });

  it('returns a structured error for an invalid pattern (never throws)', () => {
    const built = buildMatcher({ text: '(', regex: true });
    expect('error' in built).toBe(true);
  });

  it('does not loop forever on a zero-width match', () => {
    const built = buildMatcher({ text: 'x*', regex: true });
    if ('error' in built) throw new Error(built.error);
    // Should terminate and report a match at the start of "xx".
    const hits = built.match('xx ');
    expect(hits.length).toBeGreaterThan(0);
  });
});

describe('globMatcher', () => {
  it('* matches any run including slashes', () => {
    expect(globMatcher('*.ts').test('src/a.ts')).toBe(true);
    expect(globMatcher('src/*').test('src/deep/a.ts')).toBe(true);
  });

  it('? matches exactly one char', () => {
    expect(globMatcher('a?.ts').test('ab.ts')).toBe(true);
    expect(globMatcher('a?.ts').test('abc.ts')).toBe(false);
  });

  it('escapes regex metachars so a glob cannot inject a pattern', () => {
    expect(globMatcher('a.b').test('a.b')).toBe(true);
    expect(globMatcher('a.b').test('axb')).toBe(false);
  });
});

describe('globMatcher', () => {
  it.each([
    ['', '', true],
    ['', 'a', false],
    ['*', '', true],
    ['**/*.ts', 'src/deep/a.ts', true],
    ['**/*.ts', 'a.ts', false],
    ['src/**', 'src/', true],
    ['*a*a*b', 'aaab', true],
    ['*a*a*b', 'ab', false],
    ['a*a', 'a', false],
    ['*.ts', 'a.TS', false],
    ['a(1)+[x].ts', 'a(1)+[x].ts', true],
    ['a?b', 'a\nb', false],
    ['a*b', 'a\u2028b', false],
    ['a*', 'ab\n', false],
    ['*\n*', 'a\nb', true],
  ])('reads %j over %j as %s', (glob, path, matches) => {
    expect(globMatcher(glob).test(path)).toBe(matches);
  });

  it('answers a long pattern on a long path soon', () => {
    const path = 'part-'.repeat(60);
    const start = performance.now();
    expect(globMatcher(`${'*part-'.repeat(30)}*`).test(path)).toBe(true);
    expect(globMatcher(`${'*part-'.repeat(30)}*.ts`).test(path)).toBe(false);
    expect(globMatcher(`${'*part?'.repeat(30)}*.ts`).test(path)).toBe(false);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('pathPasses', () => {
  it('include empty = include everything', () => {
    expect(pathPasses('src/a.ts', [], [])).toBe(true);
  });

  it('include filters to matching paths', () => {
    const inc = parseGlobs('*.ts');
    expect(pathPasses('src/a.ts', inc, [])).toBe(true);
    expect(pathPasses('src/a.js', inc, [])).toBe(false);
  });

  it('exclude wins over include', () => {
    const inc = parseGlobs('*.ts');
    const exc = parseGlobs('*test*');
    expect(pathPasses('src/a.test.ts', inc, exc)).toBe(false);
    expect(pathPasses('src/a.ts', inc, exc)).toBe(true);
  });
});

describe('scanText', () => {
  const matcher = (text: string) => {
    const built = buildMatcher({ text });
    if ('error' in built) throw new Error(built.error);
    return built.match;
  };

  it('reports 1-based line + column and the trimmed line text', () => {
    const r = scanText('alpha\n  beta xx\ngamma', matcher('xx'), 0);
    expect(r.matches).toEqual([{ line: 2, column: 8, lineText: 'beta xx' }]);
  });

  it('strips a trailing CR so column math matches the visible line', () => {
    const r = scanText('a xx\r\nb', matcher('xx'), 0);
    expect(r.matches[0]).toMatchObject({ line: 1, column: 3 });
  });

  it('respects the per-file cap', () => {
    const text = Array.from({ length: 500 }, () => 'hit').join('\n');
    const r = scanText(text, matcher('hit'), 0, { perFileCap: 10, totalCap: 100000 });
    expect(r.matches.length).toBe(10);
    expect(r.fileTruncated).toBe(true);
  });

  it('respects the running total cap', () => {
    const text = Array.from({ length: 500 }, () => 'hit').join('\n');
    const r = scanText(text, matcher('hit'), 95, { perFileCap: 10000, totalCap: 100 });
    expect(r.totalAfter).toBe(100);
    expect(r.fileTruncated).toBe(true);
  });
});

describe('scanText — multi-line queries', () => {
  const CAPS = { perFileCap: 200, totalCap: 2000 };
  const build = (text: string) => {
    const built = buildMatcher({ text });
    if ('error' in built) throw new Error(built.error);
    return built;
  };
  const scan = (body: string, query: string) => {
    const b = build(query);
    return scanText(body, b.match, 0, CAPS, b.multiline);
  };

  it('matches a query that spans two lines', () => {
    const r = scan('alpha\nbeta\ngamma\ndelta', 'beta\ngamma');
    expect(r.matches.length).toBe(1);
    expect(r.matches[0].line).toBe(2);
  });

  it('reports the start line and first line of text for a multi-line match', () => {
    const r = scan('a\nxx foo\nbar yy\nz', 'foo\nbar');
    expect(r.matches).toEqual([{ line: 2, column: 4, lineText: 'xx foo' }]);
  });

  it('does not match a multi-line query against a file that only has the lines separately', () => {
    const r = scan('beta\nzzz\ngamma', 'beta\ngamma');
    expect(r.matches).toEqual([]);
  });

  it('normalises CRLF in the query', () => {
    expect(scan('alpha\nbeta\ngamma', 'beta\r\ngamma').matches).toEqual([
      { line: 2, column: 1, lineText: 'beta' },
    ]);
    // The other direction too: a CRLF file must still match an LF query.
    expect(scan('alpha\r\nbeta\r\ngamma\r\n', 'beta\ngamma').matches).toEqual([
      { line: 2, column: 1, lineText: 'beta' },
    ]);
  });

  it('leaves single-line behaviour unchanged', () => {
    const b = build('xx');
    expect(b.multiline).toBe(false);
    const r = scanText('alpha\n  beta xx\ngamma', b.match, 0, CAPS, b.multiline);
    expect(r.matches).toEqual([{ line: 2, column: 8, lineText: 'beta xx' }]);
  });

  it('still escapes metacharacters in a multi-line query when regex is off', () => {
    expect(scan('x\na.b\nc\n', 'a.b\nc').matches.length).toBe(1);
    expect(scan('x\naxb\nc\n', 'a.b\nc').matches).toEqual([]);
  });
});

interface MemFile {
  content: string;
  /** Raw bytes override (for binary sniff tests); defaults to utf8 of content. */
  bytes?: number[];
}
type MemTree = Record<string, Record<string, 'dir' | MemFile>>;

function memDeps(tree: MemTree, now: () => number = () => 0): ContentSearchDeps {
  const dirent = (name: string, kind: 'dir' | MemFile): Dirent => ({
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind !== 'dir',
  });
  return {
    readdir: (p: string) => {
      const node = tree[p];
      if (!node) throw new Error(`ENOENT ${p}`);
      return Object.entries(node).map(([name, kind]) => dirent(name, kind));
    },
    readFile: (p: string) => {
      // Find the file in its parent dir.
      const slash = p.lastIndexOf('/');
      const dir = p.slice(0, slash);
      const name = p.slice(slash + 1);
      const f = tree[dir]?.[name];
      if (!f || f === 'dir') throw new Error(`ENOENT ${p}`);
      const bytes = (f as MemFile).bytes ?? [...Buffer.from((f as MemFile).content, 'utf8')];
      const arr = bytes as number[] & { toString(enc: 'utf8'): string };
      arr.toString = ((enc: string) =>
        enc === 'utf8' ? (f as MemFile).content : '') as typeof arr.toString;
      return arr;
    },
    now,
  };
}

it('leaves out what is on its way to a new name, with all it holds', async () => {
  const [file, folder] = [basename(waitingIn('/p')), basename(waitingIn('/p'))];
  const tree: MemTree = {
    '/p': {
      'a.ts': { content: 'find me' },
      [file]: { content: 'find me' },
      [folder]: 'dir',
    },
    [`/p/${folder}`]: { 'b.ts': { content: 'find me' } },
  };
  const found = searchContent('/p', { text: 'find me' }, memDeps(tree));
  expect(found.files.map((f) => f.rel)).toEqual(['a.ts']);
  expect(await searchContentAsync('/p', { text: 'find me' }, memDepsAsync(tree).deps)).toEqual(
    found,
  );
});

describe('searchContent', () => {
  const tree: MemTree = {
    '/proj': {
      src: 'dir',
      'README.md': { content: 'hello world\nfind me\n' },
      node_modules: 'dir',
    },
    '/proj/src': {
      'a.ts': { content: 'const x = 1;\nfind me here\n' },
      'b.ts': { content: 'no match in here\n' },
    },
    '/proj/node_modules': { 'bloat.js': { content: 'find me find me\n' } },
  };

  it('groups matches by file with 1-based line/col', () => {
    const res = searchContent('/proj', { text: 'find me' }, memDeps(tree));
    const byRel = Object.fromEntries(res.files.map((f) => [f.rel, f.matches]));
    expect(byRel['README.md']).toEqual([{ line: 2, column: 1, lineText: 'find me' }]);
    expect(byRel['src/a.ts']).toEqual([{ line: 2, column: 1, lineText: 'find me here' }]);
    expect(byRel['src/b.ts']).toBeUndefined();
  });

  it('skips ignored directories (node_modules)', () => {
    const res = searchContent('/proj', { text: 'find me' }, memDeps(tree));
    expect(res.files.some((f) => f.rel.includes('node_modules'))).toBe(false);
  });

  it('applies include/exclude globs on relative paths', () => {
    const inc = searchContent('/proj', { text: 'find me', include: '*.ts' }, memDeps(tree));
    expect(inc.files.map((f) => f.rel).sort()).toEqual(['src/a.ts']);
    const exc = searchContent('/proj', { text: 'find me', exclude: 'src/*' }, memDeps(tree));
    expect(exc.files.map((f) => f.rel).sort()).toEqual(['README.md']);
  });

  it('returns an inline error for an invalid regex (no files)', () => {
    const res = searchContent('/proj', { text: '(', regex: true }, memDeps(tree));
    expect(res.error).toBeTruthy();
    expect(res.files).toEqual([]);
  });

  it('returns empty for a blank query', () => {
    const res = searchContent('/proj', { text: '' }, memDeps(tree));
    expect(res).toEqual({ files: [], truncated: false });
  });

  it('skips binary files (NUL byte sniff)', () => {
    const binTree: MemTree = {
      '/p': { 'bin.dat': { content: 'find me', bytes: [102, 0, 105, 110, 100] } },
    };
    const res = searchContent('/p', { text: 'find' }, memDeps(binTree));
    expect(res.files).toEqual([]);
  });

  it('truncates when the total cap is exhausted', () => {
    const big: MemTree = {
      '/p': {
        'a.txt': { content: Array.from({ length: 50 }, () => 'find me').join('\n') },
        'b.txt': { content: Array.from({ length: 50 }, () => 'find me').join('\n') },
      },
    };
    const res = searchContent('/p', { text: 'find me' }, memDeps(big), {
      perFileCap: 1000,
      totalCap: 10,
      timeBudgetMs: 100000,
    });
    expect(res.truncated).toBe(true);
    const total = res.files.reduce((n, f) => n + f.matches.length, 0);
    expect(total).toBe(10);
  });

  it('matches a file by NAME even when its contents do not match', () => {
    const res = searchContent('/proj', { text: 'README' }, memDeps(tree));
    const readme = res.files.find((f) => f.rel === 'README.md');
    expect(readme).toBeDefined();
    expect(readme?.nameMatch).toBe(true);
    expect(readme?.matches).toEqual([]); // "README" isn't in the file body
  });

  it('matches a FOLDER name (path segment), surfacing files under it', () => {
    const res = searchContent('/proj', { text: 'src' }, memDeps(tree));
    const rels = res.files.map((f) => f.rel).sort();
    expect(rels).toEqual(['src/a.ts', 'src/b.ts']);
    expect(res.files.every((f) => f.nameMatch === true)).toBe(true);
  });

  it('flags nameMatch on a file that matches BOTH name and contents', () => {
    // "a.ts" appears in the path; the body also contains "a.ts" here.
    const t: MemTree = { '/p': { 'a.ts': { content: 'see a.ts below\nx\n' } } };
    const res = searchContent('/p', { text: 'a.ts' }, memDeps(t));
    const f = res.files.find((x) => x.rel === 'a.ts');
    expect(f?.nameMatch).toBe(true);
    expect(f?.matches.length).toBe(1);
  });

  it('honours include/exclude on name matches too', () => {
    const res = searchContent('/proj', { text: 'a.ts', exclude: 'src/*' }, memDeps(tree));
    expect(res.files).toEqual([]);
  });

  it('surfaces a name match for a binary/oversize file (no content scan)', () => {
    const binTree: MemTree = {
      '/p': { 'logo.png': { content: '', bytes: [137, 80, 0, 78, 71] } },
    };
    const res = searchContent('/p', { text: 'logo' }, memDeps(binTree));
    expect(res.files.map((f) => f.rel)).toEqual(['logo.png']);
    expect(res.files[0]?.nameMatch).toBe(true);
  });

  it('does not flag nameMatch on a normal content-only hit', () => {
    const res = searchContent('/proj', { text: 'find me' }, memDeps(tree));
    expect(res.files.every((f) => f.nameMatch === undefined)).toBe(true);
  });

  it('truncates when the time budget is exhausted (partial results)', () => {
    let t = 0;
    const clock = () => {
      t += 1000;
      return t;
    };
    const res = searchContent('/proj', { text: 'find me' }, memDeps(tree, clock), {
      perFileCap: 1000,
      totalCap: 1000,
      timeBudgetMs: 1,
    });
    expect(res.truncated).toBe(true);
  });
});

interface AsyncMemOpts {
  now?: () => number;
  /** Overrides the reported size (bytes) for a rel path — to exercise the size gate. */
  sizeOverride?: (abs: string) => number | undefined;
  isCancelled?: () => boolean;
}

/** Async deps over the same in-memory tree, tracking readFile / yield calls for assertions. */
function memDepsAsync(tree: MemTree, opts: AsyncMemOpts = {}) {
  const sync = memDeps(tree, opts.now);
  const reads: string[] = [];
  let yields = 0;
  const deps = {
    readdir: async (p: string) => sync.readdir(p),
    fileSize: async (abs: string) => {
      const forced = opts.sizeOverride?.(abs);
      if (forced !== undefined) return forced;
      return sync.readFile(abs).length;
    },
    readFile: async (abs: string) => {
      reads.push(abs);
      return sync.readFile(abs);
    },
    now: opts.now ?? (() => 0),
    yieldToEventLoop: async () => {
      yields++;
    },
    isCancelled: opts.isCancelled,
  };
  return { deps, reads, getYields: () => yields };
}

describe('searchContentAsync', () => {
  const tree: MemTree = {
    '/proj': {
      src: 'dir',
      'README.md': { content: 'hello world\nfind me\n' },
      node_modules: 'dir',
    },
    '/proj/src': {
      'a.ts': { content: 'const x = 1;\nfind me here\n' },
      'b.ts': { content: 'no match in here\n' },
    },
    '/proj/node_modules': { 'bloat.js': { content: 'find me find me\n' } },
  };

  it('matches the sync core: grouped 1-based hits, ignoring node_modules', async () => {
    const { deps } = memDepsAsync(tree);
    const res = await searchContentAsync('/proj', { text: 'find me' }, deps);
    const byRel = Object.fromEntries(res.files.map((f) => [f.rel, f.matches]));
    expect(byRel['README.md']).toEqual([{ line: 2, column: 1, lineText: 'find me' }]);
    expect(byRel['src/a.ts']).toEqual([{ line: 2, column: 1, lineText: 'find me here' }]);
    expect(res.files.some((f) => f.rel.includes('node_modules'))).toBe(false);
  });

  it('aborts cooperatively when isCancelled flips (returns partial + truncated)', async () => {
    const { deps, reads } = memDepsAsync(tree, { isCancelled: () => true });
    const res = await searchContentAsync('/proj', { text: 'find me' }, deps);
    expect(res.truncated).toBe(true);
    expect(res.files).toEqual([]);
    expect(reads).toEqual([]); // aborted before reading any file
  });

  it('size-gates BEFORE reading: an oversize file is never slurped, but still name-matches', async () => {
    const { deps, reads } = memDepsAsync(tree, {
      sizeOverride: (abs) => (abs.endsWith('README.md') ? 5 * 1024 * 1024 : undefined),
    });
    const res = await searchContentAsync('/proj', { text: 'README' }, deps);
    const readme = res.files.find((f) => f.rel === 'README.md');
    expect(readme?.nameMatch).toBe(true);
    expect(readme?.matches).toEqual([]); // content never scanned
    expect(reads.some((p) => p.endsWith('README.md'))).toBe(false); // never read
  });

  it('returns an inline error for an invalid regex (no files, nothing read)', async () => {
    const { deps, reads } = memDepsAsync(tree);
    const res = await searchContentAsync('/proj', { text: '(', regex: true }, deps);
    expect(res.error).toBeTruthy();
    expect(res.files).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('honours the time budget with partial results', async () => {
    let t = 0;
    const { deps } = memDepsAsync(tree, {
      now: () => {
        t += 1000;
        return t;
      },
    });
    const res = await searchContentAsync('/proj', { text: 'find me' }, deps, {
      perFileCap: 1000,
      totalCap: 1000,
      timeBudgetMs: 1,
    });
    expect(res.truncated).toBe(true);
    expect(res.truncatedBy).toBe('time');
  });
});

describe('searchContentAsync — candidate file list (gitignore-driven)', () => {
  const tree: MemTree = {
    '/proj': {
      src: 'dir',
      vendor: 'dir',
      'README.md': { content: 'hello world\nfind me\n' },
    },
    '/proj/src': {
      'a.ts': { content: 'const x = 1;\nfind me here\n' },
      'b.ts': { content: 'no match in here\n' },
    },
    // A gitignored tree still present on disk. It must NOT be searched when a candidate
    // list is supplied, because the caller (git ls-files) leaves it out of the list.
    '/proj/vendor': { 'bloat.ts': { content: 'find me find me\n' } },
  };

  // The git-tracked+untracked-unignored set: everything except the gitignored vendor/ tree.
  const candidates = [
    { abs: '/proj/README.md', rel: 'README.md' },
    { abs: '/proj/src/a.ts', rel: 'src/a.ts' },
    { abs: '/proj/src/b.ts', rel: 'src/b.ts' },
  ];

  it('searches only the provided files — a gitignored path is absent (never read)', async () => {
    const { deps, reads } = memDepsAsync(tree);
    const res = await searchContentAsync(
      '/proj',
      { text: 'find me' },
      { ...deps, files: candidates },
    );
    const rels = res.files.map((f) => f.rel).sort();
    expect(rels).toEqual(['README.md', 'src/a.ts']);
    expect(res.files.some((f) => f.rel.includes('vendor'))).toBe(false);
    expect(reads.some((p) => p.includes('vendor'))).toBe(false);
  });

  it('does not readdir when driven by a candidate list', async () => {
    const { deps } = memDepsAsync(tree);
    let readdirs = 0;
    const res = await searchContentAsync(
      '/proj',
      { text: 'find me' },
      {
        ...deps,
        readdir: async (p: string) => {
          readdirs++;
          return deps.readdir(p);
        },
        files: candidates,
      },
    );
    expect(readdirs).toBe(0);
    expect(res.files.length).toBeGreaterThan(0);
  });

  it('still applies include/exclude globs to the candidate list', async () => {
    const { deps } = memDepsAsync(tree);
    const inc = await searchContentAsync(
      '/proj',
      { text: 'find me', include: '*.ts' },
      { ...deps, files: candidates },
    );
    expect(inc.files.map((f) => f.rel).sort()).toEqual(['src/a.ts']);
    const exc = await searchContentAsync(
      '/proj',
      { text: 'find me', exclude: 'src/*' },
      { ...deps, files: candidates },
    );
    expect(exc.files.map((f) => f.rel).sort()).toEqual(['README.md']);
  });

  it('honours the total cap over the candidate list (partial + truncated)', async () => {
    const big = [
      { abs: '/p/a.txt', rel: 'a.txt' },
      { abs: '/p/b.txt', rel: 'b.txt' },
    ];
    const bigTree: MemTree = {
      '/p': {
        'a.txt': { content: Array.from({ length: 50 }, () => 'find me').join('\n') },
        'b.txt': { content: Array.from({ length: 50 }, () => 'find me').join('\n') },
      },
    };
    const { deps } = memDepsAsync(bigTree);
    const res = await searchContentAsync(
      '/p',
      { text: 'find me' },
      { ...deps, files: big },
      { perFileCap: 1000, totalCap: 10, timeBudgetMs: 100000 },
    );
    expect(res.truncated).toBe(true);
    expect(res.truncatedBy).toBe('limit');
    const total = res.files.reduce((n, f) => n + f.matches.length, 0);
    expect(total).toBe(10);
  });

  it('a search that runs out of time after a per-file clip reads as time, not limit', async () => {
    const list = [
      { abs: '/p/a.txt', rel: 'a.txt' },
      { abs: '/p/b.txt', rel: 'b.txt' },
    ];
    const memTree: MemTree = {
      '/p': {
        'a.txt': { content: Array.from({ length: 50 }, () => 'find me').join('\n') },
        'b.txt': { content: 'find me\n' },
      },
    };
    // start, then a.txt's budget check, are inside the budget; b.txt's is past it.
    const clock = [0, 0];
    const { deps } = memDepsAsync(memTree, { now: () => clock.shift() ?? 1e9 });
    const res = await searchContentAsync(
      '/p',
      { text: 'find me' },
      { ...deps, files: list },
      { perFileCap: 5, totalCap: 1000, timeBudgetMs: 10 },
    );
    expect(res.files.map((f) => f.rel)).toEqual(['a.txt']);
    expect(res.truncatedBy).toBe('time');
  });

  it('aborts the candidate list cooperatively when isCancelled flips', async () => {
    const { deps, reads } = memDepsAsync(tree, { isCancelled: () => true });
    const res = await searchContentAsync(
      '/proj',
      { text: 'find me' },
      { ...deps, files: candidates },
    );
    expect(res.truncated).toBe(true);
    expect(res.files).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('honours the time budget over the candidate list (partial results)', async () => {
    let t = 0;
    const { deps } = memDepsAsync(tree, {
      now: () => {
        t += 1000;
        return t;
      },
    });
    const res = await searchContentAsync(
      '/proj',
      { text: 'find me' },
      { ...deps, files: candidates },
      { perFileCap: 1000, totalCap: 1000, timeBudgetMs: 1 },
    );
    expect(res.truncated).toBe(true);
  });

  it('size-gates candidate files before reading (name match still surfaces)', async () => {
    const { deps, reads } = memDepsAsync(tree, {
      sizeOverride: (abs) => (abs.endsWith('README.md') ? 5 * 1024 * 1024 : undefined),
    });
    const res = await searchContentAsync(
      '/proj',
      { text: 'README' },
      { ...deps, files: candidates },
    );
    const readme = res.files.find((f) => f.rel === 'README.md');
    expect(readme?.nameMatch).toBe(true);
    expect(readme?.matches).toEqual([]);
    expect(reads.some((p) => p.endsWith('README.md'))).toBe(false);
  });
});

describe('isStaleResponse', () => {
  it('is stale when the response id is not the latest issued', () => {
    expect(isStaleResponse(1, 2)).toBe(true);
    expect(isStaleResponse(2, 2)).toBe(false);
  });
});

describe('noResultsMessage', () => {
  it('says nothing matches only when the whole project was searched', () => {
    expect(noResultsMessage('foo', false)).toEqual({
      title: 'No results',
      hint: 'Nothing matches "foo".',
    });
  });

  it('does not claim "nothing matches" when the time limit cut the search short', () => {
    const m = noResultsMessage('foo', true);
    expect(m.title).toBe('Search stopped early');
    expect(m.hint).not.toMatch(/Nothing matches/);
    expect(m.hint).toMatch(/time limit/);
    expect(noResultsMessage('foo', true, 'time')).toEqual(m);
  });

  it('names the size limit, and offers no retry, when a limit cut the search short', () => {
    expect(noResultsMessage('foo', true, 'limit')).toEqual({
      title: 'Search stopped early',
      hint: 'No matches for "foo" before the size limit.',
    });
  });
});

describe('multi-line query end to end', () => {
  const t: MemTree = {
    '/p': {
      'hit.ts': { content: 'const a = 1;\nconst b = 2;\n' },
      'miss.ts': { content: 'const a = 1;\nzzz\nconst b = 2;\n' },
    },
  };
  const spanning = 'const a = 1;\nconst b = 2;';

  it('finds a span that crosses a line boundary in a file', () => {
    const res = searchContent('/p', { text: spanning }, memDeps(t));
    expect(res.files.map((f) => f.rel)).toEqual(['hit.ts']);
    expect(res.files[0]?.matches).toEqual([{ line: 1, column: 1, lineText: 'const a = 1;' }]);
  });

  // The async walker is the one the host runs (apps/desktop/main/workbench/content-search-fs.ts), so it gets its
  // own end-to-end case rather than trusting the sync twin.
  it('finds the same span through the async walker', async () => {
    const { deps } = memDepsAsync(t);
    const res = await searchContentAsync('/p', { text: spanning }, deps);
    expect(res.files.map((f) => f.rel)).toEqual(['hit.ts']);
    expect(res.files[0]?.matches).toEqual([{ line: 1, column: 1, lineText: 'const a = 1;' }]);
  });
});

describe('very long lines', () => {
  const matcher = (text: string, extra: object = {}) => {
    const built = buildMatcher({ text, ...extra });
    if ('error' in built) throw new Error(built.error);
    return built;
  };
  const far = (tail: string) => `${'x'.repeat(200_000)}${tail}`;

  it('searches the whole of a long line for a short term', () => {
    expect(matcher('needle').match(far('needle'))).toEqual([{ col: 200_000, len: 6 }]);
  });

  it.each([
    ['literal', {}],
    ['whole word', { wholeWord: true }],
    ['regular expression', { regex: true }],
  ])('finds a long term far along a very long line, soon: %s', (_, mode) => {
    const term = 'n'.repeat(1000);
    const { match } = matcher(term, mode);
    const start = performance.now();
    const hits = match(far(` ${term}`));
    expect(performance.now() - start).toBeLessThan(1500);
    expect(hits).toEqual([{ col: 200_001, len: 1000 }]);
  });

  it('finds a long term of several lines far into a text', async () => {
    const term = `${'n'.repeat(1000)}\nz`;
    const tree: MemTree = { '/p': { a: { content: `${'x'.repeat(600_000)}${term}` } } };
    const caps = { perFileCap: 200, totalCap: 200, timeBudgetMs: 2000 };
    const found = await searchContentAsync('/p', { text: term }, memDepsAsync(tree).deps, caps);
    expect(found).toMatchObject({ truncated: false });
    expect(found.files[0]?.matches).toHaveLength(1);
  });

  it('finds a long selection of several lines near the end of a large file', () => {
    const selection = Array.from({ length: 40 }, (_, i) => `const value${i} = ${i};`).join('\n');
    const long = `${selection}\n${'y'.repeat(1000 - selection.length - 1)}`;
    const before = 'const other = 0;\n'.repeat(20_000);
    const tree: MemTree = { '/p': { a: { content: `${before}${long}` } } };
    const found = searchContent('/p', { text: long }, memDeps(tree));
    expect(found.truncated).toBe(false);
    expect(found.files[0]?.matches[0]?.line).toBe(20_001);
  });

  it('trims a line once however many hits it has', () => {
    const built = matcher('ab');
    const trims = vi.spyOn(String.prototype, 'trim');
    const found = scanText(`  ${'ab '.repeat(40)}`, built.match, 0, undefined, false, 60);
    const calls = trims.mock.calls.length;
    trims.mockRestore();
    expect(found.matches).toHaveLength(40);
    expect(calls).toBe(1);
  });
});

describe('long literal terms', () => {
  const matches = (text: string, line: string, extra: object = {}) => {
    const built = buildMatcher({ text, ...extra });
    if ('error' in built) throw new Error(built.error);
    return built.match(line);
  };
  const soon = (run: () => unknown) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(1500);
  };

  it.each([
    ['any case', 'Ab', {}, 'ab AB aB', [0, 3, 6]],
    ['the same case', 'Ab', { matchCase: true }, 'ab Ab', [3]],
    ['no two that overlap', 'a\na', {}, 'a\na\na\na\na', [0, 4]],
    ['whole words', 'ab', { wholeWord: true }, 'abc ab xab ab_ .ab.', [4, 16]],
    ['a whole word that overlaps one inside a word', 'a a', { wholeWord: true }, 'xa a a', [3]],
    ['a term that does not start a word', '(a)', { wholeWord: true }, 'x (a) x(a)y', []],
    ['one code unit for one', 'é ß ſ K', {}, 'É ß ſ k \u212a', [0]],
    ['neither half of a letter that becomes two', 'ss', {}, 'ß SS', [2]],
  ])('match the same without an expression: %s', (_, text, mode, line, cols) => {
    expect(literalMatcher(text, mode)(line).map((hit) => hit.col)).toEqual(cols);
  });

  it('are found at a length that an expression does not take', () => {
    const term = 'n'.repeat(100_000);
    expect(matches(term, `x ${term} x`)).toEqual([{ col: 2, len: term.length }]);
    const tree: MemTree = { '/p': { a: { content: `one\n${term}\ntwo\n` } } };
    const found = searchContent('/p', { text: `${term}\ntwo` }, memDeps(tree));
    expect(found.files[0]?.matches.map((match) => [match.line, match.column])).toEqual([[2, 1]]);
  });

  // The length that an expression can't take differs between Node and Electron, so no expression may get such a term.
  it.each([32_766, 32_767, 32_768])(
    'are found at %i characters without an expression',
    (length) => {
      const term = 'n'.repeat(length);
      const run = vi.spyOn(RegExp.prototype, 'exec');
      const found = [{}, { matchCase: true }, { wholeWord: true }].map((extra) =>
        ['n', term, `x ${term} x`].map((line) => matches(term, line, extra).map((hit) => hit.col)),
      );
      const longest = Math.max(
        ...run.mock.contexts.map((expression) => (expression as RegExp).source.length),
      );
      run.mockRestore();
      expect(found).toEqual(Array(3).fill([[], [0], [2]]));
      expect(longest).toBeLessThan(100);
    },
  );

  it('over several lines are matched soon among many near misses', () => {
    const half = '\n'.repeat(16_000);
    soon(() => expect(matches(`${half}x${half}`, '\n'.repeat(200_000))).toEqual([]));
  });

  it('on one line are matched soon among many near misses', () => {
    const half = 'a'.repeat(16_000);
    soon(() => expect(matches(`${half}b${half}`, 'a'.repeat(400_000))).toEqual([]));
  });

  it('are the error of the search where a regular expression is too large', async () => {
    const query = { text: 'n'.repeat(40_000), regex: true };
    const refused = { files: [], truncated: false, error: expect.stringContaining('too large') };
    const tree: MemTree = { '/p': { a: { content: 'one\n' } } };
    expect(await searchContentAsync('/p', query, memDepsAsync(tree).deps)).toEqual(refused);
    expect(searchContent('/p', query, memDeps(tree))).toEqual(refused);
  });

  it('stop inside a file once the time budget is used up', async () => {
    const tree: MemTree = {
      '/p': { a: { content: `${`${'x'.repeat(100_000)}\n`.repeat(8)}needle` } },
    };
    let now = 0;
    const found = await searchContentAsync(
      '/p',
      { text: 'needle' },
      { ...memDepsAsync(tree).deps, now: () => now++ },
      { perFileCap: 200, totalCap: 200, timeBudgetMs: 2 },
    );
    expect(found).toMatchObject({ files: [], truncated: true, truncatedBy: 'time' });
  });
});

it('stops the files of one place at what is left of its matches', async () => {
  const tree: MemTree = {
    '/p': { a: { content: 'needle\n'.repeat(3) }, b: { content: 'needle\n'.repeat(9) } },
  };
  const found = await searchContentAsync(
    '/p',
    { text: 'needle' },
    {
      ...memDepsAsync(tree).deps,
      files: ['a', 'b'].map((rel) => ({ rel, abs: `/p/${rel}`, place: 0 })),
    },
    { perFileCap: 200, totalCap: 100, timeBudgetMs: 2000, placeCap: 5 },
  );
  expect(found.files.map((file) => file.matches.length)).toEqual([3, 2]);
  expect(found).toMatchObject({ truncated: true, truncatedBy: 'limit' });
});

it('finds a long term far along a very long line, and says nothing was cut', async () => {
  const term = 'n'.repeat(2000);
  const tree: MemTree = { '/p': { a: { content: `${'x'.repeat(100_000)}${term}` } } };
  const caps = { perFileCap: 200, totalCap: 200, timeBudgetMs: 2000 };
  const found = await searchContentAsync('/p', { text: term }, memDepsAsync(tree).deps, caps);
  expect(found).toMatchObject({ truncated: false });
  expect(found.files[0]?.matches).toMatchObject([{ line: 1, column: 100_001 }]);
  expect(searchContent('/p', { text: term }, memDeps(tree))).toMatchObject({ truncated: false });
});

describe('a search that shares the loop', () => {
  const soon = (run: () => unknown, ms: number) => {
    const start = performance.now();
    run();
    expect(performance.now() - start).toBeLessThan(ms);
  };
  /** A clock that moves 5 ms each time it is read. */
  const ticking = () => {
    let t = 0;
    return () => (t += 5);
  };
  const caps = { perFileCap: 200, totalCap: 200, timeBudgetMs: 1e9 };

  it('only reads an expression when it builds the matcher', () => {
    const run = vi.spyOn(RegExp.prototype, 'exec');
    const built = buildMatcher({ text: 'a+b', regex: true });
    const ran = run.mock.contexts.map((expression) => (expression as RegExp).source);
    run.mockRestore();
    expect(built).toHaveProperty('match');
    expect(ran).not.toContain('a+b');
  });

  it('gives turns by the clock while it walks files that the patterns leave out', async () => {
    const tree: MemTree = {
      '/p': Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, { content: '' }])),
    };
    const { deps, reads, getYields } = memDepsAsync(tree, { now: ticking() });
    await searchContentAsync('/p', { text: 'x', include: 'none' }, deps, caps);
    expect(reads).toEqual([]);
    expect(getYields()).toBeGreaterThan(5);
  });

  it('gives turns inside a long file', async () => {
    const tree: MemTree = { '/p': { a: { content: `${'x'.repeat(100)}\n`.repeat(5000) } } };
    const { deps, getYields } = memDepsAsync(tree, { now: ticking() });
    await searchContentAsync('/p', { text: 'needle' }, deps, caps);
    expect(getYields()).toBeGreaterThan(5);
  });

  it('matches many patterns with `?` soon', () => {
    const patterns = parseGlobs(Array.from({ length: 800 }, () => '*a?b').join(','));
    const paths = Array.from({ length: 5000 }, (_, i) => `${'a'.repeat(115)}/${1000 + i}`);
    soon(
      () => expect(paths.filter((path) => pathPasses(path, [], patterns))).toHaveLength(5000),
      1000,
    );
  });

  it.each([
    ['a?c', ['abc', 'xabc', 'ac'], ['abc']],
    ['*a?c*', ['xxabcxx', 'aac', 'a\nc', 'ac'], ['xxabcxx', 'aac']],
    ['??', ['ab', 'a', 'abc', 'a\n'], ['ab']],
    ['*??b*??b', ['xxbxxb', 'xxbb', 'aab-aab'], ['xxbxxb', 'aab-aab']],
    ['*a?', ['ba', 'bab', 'a\n'], ['bab']],
  ])('matches the pieces of %s in order', (glob, paths, matched) => {
    expect(paths.filter((path) => globMatcher(glob).test(path))).toEqual(matched);
  });
});
