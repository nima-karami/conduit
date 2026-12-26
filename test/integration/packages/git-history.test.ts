import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '../../helpers/clean-git-env';
import type { CommitNode } from '../../../packages/workspace/protocol';
import {
  __resetHistoryGitAvailableForTest,
  assignLanes,
  buildSearchArgs,
  classifyHistory,
  escapePickaxeRegex,
  getCommitDiff,
  getHistory,
  getRangeDiff,
  parseCommits,
  parseNameStatusZ,
  parseRawZ,
  searchHistory,
} from '../../../packages/workspace/source-control/git-history';

const RS = '\x1e';
const US = '\x1f';

/** Build one PRETTY_FORMAT record (fields US-separated, RS-prefixed) the way git emits. */
function rec(f: {
  sha: string;
  parents?: string;
  refs?: string;
  author?: string;
  email?: string;
  at?: string;
  subject?: string;
  body?: string;
}): string {
  return (
    RS +
    [
      f.sha,
      f.parents ?? '',
      f.refs ?? '',
      f.author ?? 'Ada',
      f.email ?? 'ada@example.com',
      f.at ?? '1700000000',
      f.subject ?? 'subject',
      f.body ?? '',
    ].join(US)
  );
}

describe('parseCommits', () => {
  it('parses sha/parents/author/email/date/subject across a multi-commit log', () => {
    const stdout =
      rec({ sha: 'aaa', parents: 'bbb ccc', subject: 'merge', at: '1700000001' }) +
      rec({ sha: 'bbb', parents: 'ddd', subject: 'feature work', at: '1700000002' }) +
      rec({ sha: 'ddd', parents: '', subject: 'root', at: '1700000003' });
    const commits = parseCommits(stdout);
    expect(commits.map((c) => c.sha)).toEqual(['aaa', 'bbb', 'ddd']);
    expect(commits[0].parents).toEqual(['bbb', 'ccc']);
    expect(commits[1].parents).toEqual(['ddd']);
    expect(commits[2].parents).toEqual([]); // root commit: no parents
    expect(commits[0].author).toBe('Ada');
    expect(commits[0].email).toBe('ada@example.com');
    expect(commits[0].subject).toBe('merge');
  });

  it('stores date as unix SECONDS (the raw %at value), not ms', () => {
    const commits = parseCommits(rec({ sha: 'a', at: '1700000000' }));
    expect(commits[0].date).toBe(1700000000);
  });

  it('parses refs: strips prefixes and keeps HEAD/branch/remote/tag distinction', () => {
    const stdout = rec({
      sha: 'a',
      refs: 'HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1.0',
    });
    const refs = parseCommits(stdout)[0].refs;
    expect(refs).toContainEqual({ kind: 'head', name: 'HEAD' });
    expect(refs).toContainEqual({ kind: 'branch', name: 'main' });
    expect(refs).toContainEqual({ kind: 'remote', name: 'origin/main' });
    expect(refs).toContainEqual({ kind: 'tag', name: 'v1.0' });
  });

  it('treats a bare detached HEAD decoration as a lone head ref', () => {
    expect(parseCommits(rec({ sha: 'a', refs: 'HEAD' }))[0].refs).toEqual([
      { kind: 'head', name: 'HEAD' },
    ]);
  });

  it('keeps a multi-line body (incl. blank lines) and omits an empty body', () => {
    const multiline = parseCommits(rec({ sha: 'a', subject: 's', body: 'line1\n\nline3' }))[0];
    expect(multiline.body).toBe('line1\n\nline3');
    const empty = parseCommits(rec({ sha: 'b', body: '' }))[0];
    expect(empty.body).toBeUndefined();
  });

  it('tolerates a trailing newline/RS and skips malformed records', () => {
    const stdout = `${rec({ sha: 'a' })}\n${RS}too${US}few`;
    const commits = parseCommits(stdout);
    expect(commits).toHaveLength(1);
    expect(commits[0].sha).toBe('a');
  });
});

describe('parseRawZ', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const Z = '0'.repeat(40);
  it('gives each side its blob id, null for the side a commit adds or deletes', () => {
    const stdout = `:100644 100644 ${A} ${B} M\0m.ts\0:000000 100644 ${Z} ${B} A\0n.ts\0:100644 000000 ${A} ${Z} D\0d.ts\0`;
    expect(parseRawZ(stdout)).toEqual([
      { status: 'M', rel: 'm.ts', headBlob: A, workBlob: B },
      { status: 'A', rel: 'n.ts', headBlob: null, workBlob: B },
      { status: 'D', rel: 'd.ts', headBlob: A, workBlob: null },
    ]);
  });
  it('reads both paths of a rename, the old one as the head side', () => {
    const stdout = `:100644 100644 ${A} ${B} R090\0old.ts\0new.ts\0`;
    expect(parseRawZ(stdout)).toEqual([
      { status: 'R090', rel: 'new.ts', oldPath: 'old.ts', headBlob: A, workBlob: B },
    ]);
  });
});

describe('parseNameStatusZ', () => {
  it('parses A/M/D entries as status + single path', () => {
    const stdout = 'A\0new.ts\0M\0mod.ts\0D\0gone.ts\0';
    expect(parseNameStatusZ(stdout)).toEqual([
      { status: 'A', rel: 'new.ts' },
      { status: 'M', rel: 'mod.ts' },
      { status: 'D', rel: 'gone.ts' },
    ]);
  });

  it('captures BOTH old and new paths for a rename (R) entry', () => {
    // -z rename triple: status \0 OLD \0 NEW \0 — the old path is the head/base side.
    const stdout = 'R096\0src/old-name.ts\0src/new-name.ts\0';
    expect(parseNameStatusZ(stdout)).toEqual([
      { status: 'R096', rel: 'src/new-name.ts', oldPath: 'src/old-name.ts' },
    ]);
  });

  it('captures both paths for a copy (C) entry and mixes with plain entries', () => {
    const stdout = 'M\0a.ts\0C100\0a.ts\0b.ts\0';
    expect(parseNameStatusZ(stdout)).toEqual([
      { status: 'M', rel: 'a.ts' },
      { status: 'C100', rel: 'b.ts', oldPath: 'a.ts' },
    ]);
  });
});

/** Terse CommitNode factory for hand-built topologies. */
function c(sha: string, parents: string[] = []): CommitNode {
  return { sha, parents, refs: [], author: 'a', date: 0, subject: sha };
}

describe('assignLanes', () => {
  it('places a linear chain entirely in lane 0', () => {
    const layout = assignLanes([c('a', ['b']), c('b', ['d']), c('d', [])]);
    expect(layout.rows).toEqual([
      { sha: 'a', lane: 0 },
      { sha: 'b', lane: 0 },
      { sha: 'd', lane: 0 },
    ]);
    expect(layout.laneCount).toBe(1);
    expect(layout.edges).toEqual([
      { fromSha: 'a', toSha: 'b', fromLane: 0, toLane: 0 },
      { fromSha: 'b', toSha: 'd', fromLane: 0, toLane: 0 },
    ]);
  });

  it('routes a fork+merge so the branch gets its own lane and the merge has two edges', () => {
    // Topology (newest first, date-order):
    //   M  (merge of A and B)
    //   A  -> base   (mainline)
    //   B  -> base   (side branch)
    //   base (root)
    const layout = assignLanes([
      c('M', ['A', 'B']),
      c('A', ['base']),
      c('B', ['base']),
      c('base', []),
    ]);
    const laneOf = (sha: string) => layout.rows.find((r) => r.sha === sha)?.lane;
    expect(laneOf('M')).toBe(0);
    expect(laneOf('A')).toBe(0); // first-parent mainline stays in lane 0
    expect(laneOf('B')).toBe(1); // side branch occupies a separate lane
    expect(laneOf('base')).toBe(0); // base reclaims the lowest waiting lane

    // The merge commit M emits one edge per parent, to DIFFERENT lanes.
    const mEdges = layout.edges.filter((e) => e.fromSha === 'M');
    expect(mEdges).toHaveLength(2);
    const aEdge = mEdges.find((e) => e.toSha === 'A');
    const bEdge = mEdges.find((e) => e.toSha === 'B');
    expect(aEdge).toMatchObject({ fromLane: 0, toLane: 0 }); // first parent continues lane 0
    expect(bEdge).toMatchObject({ fromLane: 0, toLane: 1 }); // second parent branches lane 1
    expect(layout.laneCount).toBe(2);

    // Both A and B converge on `base`: A keeps lane 0, B's link joins lane 0 too.
    expect(layout.edges.find((e) => e.fromSha === 'A')).toMatchObject({ toSha: 'base', toLane: 0 });
    expect(layout.edges.find((e) => e.fromSha === 'B')).toMatchObject({ toSha: 'base', toLane: 0 });
  });

  it('terminates a root commit lane (a root emits no edges)', () => {
    const layout = assignLanes([c('a', ['root']), c('root', [])]);
    expect(layout.edges.filter((e) => e.fromSha === 'root')).toHaveLength(0);
    expect(layout.laneCount).toBe(1);
  });
});

describe('classifyHistory', () => {
  it('maps a spawn failure (git missing / not-a-repo / timeout / non-zero exit) to error', () => {
    expect(classifyHistory({ kind: 'exec-error' })).toBe('error');
  });

  it('maps a clean exit with commits to ok', () => {
    expect(classifyHistory({ kind: 'exit-ok', commitCount: 1 })).toBe('ok');
    expect(classifyHistory({ kind: 'exit-ok', commitCount: 42 })).toBe('ok');
  });

  it('maps a clean exit with zero commits to empty (a valid but commit-less repo)', () => {
    expect(classifyHistory({ kind: 'exit-ok', commitCount: 0 })).toBe('empty');
  });
});

describe('escapePickaxeRegex', () => {
  it('escapes regex metacharacters so a query matches literally', () => {
    expect(escapePickaxeRegex('a.b*c')).toBe('a\\.b\\*c');
    expect(escapePickaxeRegex('fn(x)')).toBe('fn\\(x\\)');
    expect(escapePickaxeRegex('a[b]|c')).toBe('a\\[b\\]\\|c');
    expect(escapePickaxeRegex('back\\slash')).toBe('back\\\\slash');
  });

  it('leaves a plain query untouched', () => {
    expect(escapePickaxeRegex('markdown')).toBe('markdown');
  });
});

describe('buildSearchArgs', () => {
  it('maps message → --grep, author → --author, content → -G (all case-insensitive)', () => {
    const msg = buildSearchArgs('message', 'markdown', 500);
    expect(msg).toContain('--grep=markdown');
    expect(msg).toContain('--fixed-strings');
    const author = buildSearchArgs('author', 'Ada', 500);
    expect(author).toContain('--author=Ada');
    const content = buildSearchArgs('content', 'ZORP', 500);
    expect(content).toContain('-GZORP');
    for (const args of [msg, author, content]) {
      expect(args).toContain('--regexp-ignore-case');
      expect(args).toContain('--all');
      expect(args).toContain('--max-count=501');
    }
  });

  it('escapes a regex-metachar query only for the -G (pickaxe) form', () => {
    expect(buildSearchArgs('content', 'fn(x)', 500)).toContain('-Gfn\\(x\\)');
    // --grep/--author are --fixed-strings, so the query is passed verbatim (no escaping).
    expect(buildSearchArgs('message', 'fn(x)', 500)).toContain('--grep=fn(x)');
  });

  it('INJECTION GUARD: a leading-dash query is glued to its flag, never a bare arg git could parse as a flag', () => {
    const msg = buildSearchArgs('message', '-force', 500);
    expect(msg).toContain('--grep=-force');
    expect(msg).not.toContain('-force');
    const author = buildSearchArgs('author', '--output=/etc/pwn', 500);
    expect(author).toContain('--author=--output=/etc/pwn');
    // The dangerous token must never appear as its own arg (it would become a git flag).
    expect(author.filter((a) => a === '--output=/etc/pwn')).toHaveLength(0);
    const content = buildSearchArgs('content', '-x', 500);
    expect(content).toContain('-G-x');
    expect(content).not.toContain('-x');
  });
});

describe('getHistory (integration, this repo)', () => {
  const gitPresent = (() => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  // Real-git integration: each spawn needs headroom under full-suite load (the 5s default is
  // starved by parallel import/transform contention; these pass fast in isolation). The timeout
  // MUST be the per-`it` 3rd arg — a `describe(..., 30_000)` 3rd arg does NOT propagate to
  // `it.runIf` tests in vitest 4, which is why this flaked at the 5s default before.
  const INTEGRATION_TIMEOUT_MS = 30_000;

  it.runIf(gitPresent)(
    'returns real commits with HEAD present and valid parent links',
    async () => {
      const { commits } = await getHistory(process.cwd(), { limit: 50 });
      expect(commits.length).toBeGreaterThan(0);
      // HEAD must be decorated on exactly the tip it points at.
      const headCommit = commits.find((cm) => cm.refs.some((r) => r.kind === 'head'));
      expect(headCommit).toBeDefined();
      // Every listed parent that is itself within this page must reference a real sha
      // (40-hex). We assert shape, not exact shas, to stay deterministic across history.
      for (const cm of commits) {
        expect(cm.sha).toMatch(/^[0-9a-f]{40}$/);
        for (const p of cm.parents) expect(p).toMatch(/^[0-9a-f]{40}$/);
      }
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'classifies a non-repo cwd as error (git log fatals), not empty',
    async () => {
      const { commits, hasMore, state } = await getHistory(os.tmpdir(), { limit: 5 });
      expect(commits).toEqual([]);
      expect(hasMore).toBe(false);
      // A not-a-git-repo cwd must surface the retry state, not the misleading "no history".
      expect(state).toBe('error');
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'classifies a freshly-init repo with no commits as empty (valid repo, zero commits)',
    async () => {
      const repo = mkdtempSync(join(os.tmpdir(), 'conduit-empty-'));
      try {
        execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
        const { commits, hasMore, state } = await getHistory(repo, { limit: 5 });
        expect(commits).toEqual([]);
        expect(hasMore).toBe(false);
        expect(state).toBe('empty');
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
    INTEGRATION_TIMEOUT_MS,
  );
});

describe('diff producers: renamed-with-edits (integration, temp repo)', () => {
  const gitPresent = (() => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  const INTEGRATION_TIMEOUT_MS = 30_000;

  let repo = '';
  let firstSha = '';
  let renameSha = '';

  const OLD_CONTENT = ['line one', 'line two', 'line three', 'line four', ''].join('\n');
  const NEW_CONTENT = ['line one', 'line two CHANGED', 'line three', 'line four', ''].join('\n');

  beforeAll(() => {
    if (!gitPresent) return;
    repo = mkdtempSync(join(os.tmpdir(), 'conduit-rename-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'old-name.ts'), OLD_CONTENT);
    git('add', '-A');
    git('commit', '-q', '-m', 'add old-name.ts');
    firstSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
    git('mv', 'old-name.ts', 'new-name.ts');
    writeFileSync(join(repo, 'new-name.ts'), NEW_CONTENT);
    git('add', '-A');
    git('commit', '-q', '-m', 'rename + edit');
    renameSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
    __resetHistoryGitAvailableForTest();
  });

  afterAll(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  it.runIf(gitPresent)(
    'getCommitDiff reports a rename as its true diff (head from old path), not a 100% add',
    async () => {
      const { files } = await getCommitDiff(repo, renameSha);
      const doc = files.find((d) => d.path === 'new-name.ts');
      expect(doc).toBeDefined();
      // The head side MUST come from base:old-name.ts — a bug read base:new-name.ts (absent)
      // and produced an empty head, rendering the whole file as an all-green add.
      expect(doc?.head).toBe(OLD_CONTENT);
      expect(doc?.work).toBe(NEW_CONTENT);
      expect(doc?.head).not.toBe('');
      expect(doc?.head).not.toBe(doc?.work);
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'getRangeDiff (three-dot) reports a rename as its true diff across the rename',
    async () => {
      const { files } = await getRangeDiff(
        repo,
        { kind: 'commit', sha: firstSha },
        { kind: 'commit', sha: renameSha },
      );
      const doc = files.find((d) => d.path === 'new-name.ts');
      expect(doc).toBeDefined();
      expect(doc?.head).toBe(OLD_CONTENT);
      expect(doc?.work).toBe(NEW_CONTENT);
      expect(doc?.head).not.toBe('');
    },
    INTEGRATION_TIMEOUT_MS,
  );
});

describe('diff producers: Git LFS images (integration, temp repo)', () => {
  const INTEGRATION_TIMEOUT_MS = 30_000;
  // A real 1×1 PNG: the bytes must survive pointer → local object → data URL untouched.
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const REL = 'src/assets/symbols/04.png';

  let repo = '';
  let baseSha = '';
  let headSha = '';

  const pointer = (bytes: Buffer) => {
    const oid = createHash('sha256').update(bytes).digest('hex');
    return {
      oid,
      text: `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${bytes.length}\n`,
    };
  };

  beforeAll(() => {
    repo = mkdtempSync(join(os.tmpdir(), 'conduit-lfs-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
    mkdirSync(join(repo, 'src/assets/symbols'), { recursive: true });
    const { oid, text } = pointer(PNG);
    const objectDir = join(repo, '.git', 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4));
    mkdirSync(objectDir, { recursive: true });
    writeFileSync(join(objectDir, oid), PNG);
    writeFileSync(join(repo, REL), text);
    writeFileSync(join(repo, 'over-cap.png'), text.replace(/size \d+/, 'size 26214401'));
    git('add', '-A');
    git('commit', '-q', '-m', 'add png');
    headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
    __resetHistoryGitAvailableForTest();
  });

  afterAll(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  const pngIn = (url: string | undefined) =>
    url?.startsWith('data:image/png;base64,') === true &&
    Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').equals(PNG);

  it(
    'getRangeDiff ships the local LFS image, not the pointer',
    async () => {
      const { files } = await getRangeDiff(
        repo,
        { kind: 'commit', sha: baseSha },
        { kind: 'commit', sha: headSha },
      );
      const doc = files.find((d) => d.path === REL);
      expect(doc?.image?.status).toBe('added');
      expect(pngIn(doc?.image?.work?.dataUrl)).toBe(true);
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it(
    'getCommitDiff ships the local LFS image, not the pointer',
    async () => {
      const { files } = await getCommitDiff(repo, headSha);
      const doc = files.find((d) => d.path === REL);
      expect(pngIn(doc?.image?.work?.dataUrl)).toBe(true);
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it(
    'marks a Git LFS pointer over the image cap without reading the object',
    async () => {
      const commit = await getCommitDiff(repo, headSha);
      const range = await getRangeDiff(
        repo,
        { kind: 'commit', sha: baseSha },
        { kind: 'commit', sha: headSha },
      );
      for (const result of [commit, range]) {
        expect(result.files.find((d) => d.path === 'over-cap.png')?.image).toEqual({
          status: 'added',
          overCap: true,
        });
      }
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it(
    'an image whose LFS object is not local keeps its true status without a partial preview',
    async () => {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
      writeFileSync(join(repo, REL), pointer(Buffer.concat([PNG, Buffer.from([0])])).text);
      git('add', '-A');
      git('commit', '-q', '-m', 'modify png');
      const modSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
      // As after a clone that never pulled this commit's objects.
      rmSync(join(repo, '.git', 'lfs', 'objects'), { recursive: true, force: true });
      const { files } = await getCommitDiff(repo, modSha);
      const doc = files.find((d) => d.path === REL);
      expect(doc?.image).toEqual({ status: 'modified' });
    },
    INTEGRATION_TIMEOUT_MS,
  );
});

describe('diff caps: file-count + oversize (integration, temp repo)', () => {
  const gitPresent = (() => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  const INTEGRATION_TIMEOUT_MS = 30_000;
  let repo = '';
  let sha = '';

  beforeAll(() => {
    if (!gitPresent) return;
    repo = mkdtempSync(join(os.tmpdir(), 'conduit-caps-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    for (let i = 0; i < 5; i++) writeFileSync(join(repo, `f${i}.txt`), `content ${i}\n`);
    writeFileSync(join(repo, 'big.txt'), 'x'.repeat(2 * 1024 * 1024 + 10));
    git('add', '-A');
    git('commit', '-q', '-m', 'many + big');
    sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
    __resetHistoryGitAvailableForTest();
  });

  afterAll(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  it.runIf(gitPresent)(
    'caps the file count and reports truncation',
    async () => {
      const r = await getCommitDiff(repo, sha, { maxFiles: 3 });
      expect(r.files).toHaveLength(3);
      expect(r.truncated).toEqual({ shown: 3, total: 6 });
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'marks an oversize committed file without shipping its content',
    async () => {
      const r = await getCommitDiff(repo, sha, {});
      expect(r.truncated).toBeUndefined();
      const big = r.files.find((f) => f.path === 'big.txt');
      expect(big?.oversize?.bytes).toBeGreaterThan(2 * 1024 * 1024);
      expect(r.files.find((f) => f.path === 'f4.txt')?.work).toBe('content 4\n');
      expect(big?.work).toBe('');
      expect(big?.head).toBe('');
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'keeps over-cap image sides distinct from deleted and added sides',
    async () => {
      const fixture = mkdtempSync(join(os.tmpdir(), 'conduit-image-caps-'));
      try {
        const git = (...args: string[]) =>
          execFileSync(
            'git',
            [
              '-c',
              'user.name=Test',
              '-c',
              'user.email=test@example.com',
              '-c',
              'commit.gpgsign=false',
              ...args,
            ],
            { cwd: fixture },
          )
            .toString()
            .trim();
        const small = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]);
        const withinCap = Buffer.alloc(17 * 1024 * 1024, 1);
        const overCap = Buffer.alloc(25 * 1024 * 1024 + 1, 2);
        const put = (path: string, bytes: Buffer) => writeFileSync(join(fixture, path), bytes);
        git('init', '-q');
        put('grows.png', small);
        put('shrinks.png', overCap);
        put('within.png', small);
        put('removed.png', small);
        git('add', '.');
        git('commit', '-qm', 'before changes');
        const base = git('rev-parse', 'HEAD');
        put('grows.png', overCap);
        put('shrinks.png', small);
        put('within.png', withinCap);
        put('added.png', Buffer.concat([small, Buffer.from([1])]));
        rmSync(join(fixture, 'removed.png'));
        const assertSides = (files: Awaited<ReturnType<typeof getCommitDiff>>['files']) => {
          const image = (path: string) => files.find((f) => f.path === path)?.image;
          expect(image('grows.png')).toEqual({ status: 'modified', overCap: true });
          expect(image('shrinks.png')).toEqual({ status: 'modified', overCap: true });
          expect(image('within.png')?.work?.bytes).toBe(withinCap.length);
          expect(image('added.png')?.status).toBe('added');
          expect(image('removed.png')?.status).toBe('deleted');
        };
        git('add', '-N', 'added.png');
        const baseRef = { kind: 'commit', sha: base } as const;
        assertSides((await getRangeDiff(fixture, baseRef, { kind: 'working' })).files);
        git('add', '-A');
        git('commit', '-qm', 'after changes');
        const head = git('rev-parse', 'HEAD');
        assertSides((await getCommitDiff(fixture, head)).files);
        assertSides((await getRangeDiff(fixture, baseRef, { kind: 'commit', sha: head })).files);
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'keeps a tracked image in the image diff when an expected blob cannot be read',
    async () => {
      const fixture = mkdtempSync(join(os.tmpdir(), 'conduit-image-unavailable-'));
      try {
        const git = (...args: string[]) =>
          execFileSync(
            'git',
            [
              '-c',
              'user.name=Test',
              '-c',
              'user.email=test@example.com',
              '-c',
              'commit.gpgsign=false',
              ...args,
            ],
            { cwd: fixture },
          )
            .toString()
            .trim();
        const rel = 'image.svg';
        git('init', '-q');
        for (const fill of ['teal', 'blue']) {
          writeFileSync(
            join(fixture, rel),
            `<svg xmlns="http://www.w3.org/2000/svg" fill="${fill}"/>`,
          );
          git('add', rel);
          git('commit', '-qm', fill);
        }
        const sha = git('rev-parse', 'HEAD');
        const object = git('rev-parse', `${sha}:${rel}`);
        rmSync(join(fixture, '.git', 'objects', object.slice(0, 2), object.slice(2)));
        const { files } = await getCommitDiff(fixture, sha);
        const doc = files.find((file) => file.path === rel);
        expect(doc?.binary).toBe(true);
        expect(doc?.image).toEqual({ status: 'modified' });
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'attaches host numstat counts, joined by the file path',
    async () => {
      const r = await getCommitDiff(repo, sha, {});
      expect(r.files.find((f) => f.path === 'f0.txt')?.counts).toEqual({ added: 1, removed: 0 });
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'reports an error (not an empty commit) when diff-tree fails',
    async () => {
      const notARepo = mkdtempSync(join(os.tmpdir(), 'conduit-notrepo-'));
      try {
        const r = await getCommitDiff(notARepo, 'deadbeef'.repeat(5));
        expect(r.files).toEqual([]);
        expect(r.error).toBeTruthy();
      } finally {
        rmSync(notARepo, { recursive: true, force: true });
        __resetHistoryGitAvailableForTest();
      }
    },
    INTEGRATION_TIMEOUT_MS,
  );
});

describe('searchHistory (integration, temp repo)', () => {
  const gitPresent = (() => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  const INTEGRATION_TIMEOUT_MS = 30_000;

  let repo = '';

  beforeAll(() => {
    if (!gitPresent) return;
    repo = mkdtempSync(join(os.tmpdir(), 'conduit-search-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init', '-q');
    git('config', 'user.email', 'ada@example.com');
    git('config', 'user.name', 'Ada Lovelace');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'a.txt'), 'alpha\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'add alpha feature');
    // A distinct author (name + email) so an --author search is exercised.
    git('config', 'user.email', 'bob@example.com');
    git('config', 'user.name', 'Bob Builder');
    writeFileSync(join(repo, 'b.txt'), 'beta\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'fix beta bug');
    // A message with leading-dash text — the injection-guard case, searched literally.
    writeFileSync(join(repo, 'c.txt'), 'gamma\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'chore: pass -force flag');
    // A commit whose CONTENT (not message) carries a unique token, for the pickaxe (-G) path.
    writeFileSync(join(repo, 'd.txt'), 'const ZORPTOKEN = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'unrelated subject');
    __resetHistoryGitAvailableForTest();
  });

  afterAll(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  const subjects = (commits: { subject: string }[]) => commits.map((c) => c.subject);

  it.runIf(gitPresent)(
    'finds a commit by MESSAGE (--grep), case-insensitively',
    async () => {
      const lower = await searchHistory(repo, 'alpha');
      expect(subjects(lower.commits)).toContain('add alpha feature');
      expect(lower.state).toBe('ok');
      const upper = await searchHistory(repo, 'ALPHA');
      expect(subjects(upper.commits)).toContain('add alpha feature');
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'finds a commit by AUTHOR (--author) name or email',
    async () => {
      const byName = await searchHistory(repo, 'Bob');
      expect(subjects(byName.commits)).toContain('fix beta bug');
      const byEmail = await searchHistory(repo, 'bob@example.com');
      expect(subjects(byEmail.commits)).toContain('fix beta bug');
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'finds a commit by diff CONTENT (-G pickaxe), not just its message',
    async () => {
      const hit = await searchHistory(repo, 'ZORPTOKEN');
      expect(subjects(hit.commits)).toContain('unrelated subject');
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'treats a leading-dash query LITERALLY (not a git flag) and returns its commit',
    async () => {
      const hit = await searchHistory(repo, '-force');
      expect(subjects(hit.commits)).toContain('chore: pass -force flag');
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'OR-merges the criteria: a distinct sha appears at most once',
    async () => {
      const hit = await searchHistory(repo, 'a');
      const shas = hit.commits.map((c) => c.sha);
      expect(new Set(shas).size).toBe(shas.length);
    },
    INTEGRATION_TIMEOUT_MS,
  );

  it.runIf(gitPresent)(
    'a blank query yields an empty result (caller falls back to the paged view)',
    async () => {
      const blank = await searchHistory(repo, '   ');
      expect(blank.commits).toEqual([]);
      expect(blank.hasMore).toBe(false);
    },
    INTEGRATION_TIMEOUT_MS,
  );
});

describe('gitAvailable latch', () => {
  it('latches off when git is missing and short-circuits until reset', async () => {
    // A bogus git binary forces the ENOENT (not-found) path, which trips the process
    // latch so later calls never spawn. Reset afterwards so other suites aren't poisoned.
    const first = await getHistory(process.cwd(), { gitBin: 'definitely-not-git-xyz' });
    expect(first).toEqual({ commits: [], hasMore: false, state: 'error' });
    // Latched: even a valid cwd + the real binary is skipped now.
    const second = await getHistory(process.cwd(), { limit: 5 });
    expect(second).toEqual({ commits: [], hasMore: false, state: 'error' });
    __resetHistoryGitAvailableForTest();
  });
});
