import { describe, expect, it } from 'vitest';
import {
  addTrusted,
  addTrustedLink,
  isTrusted,
  isTrustedAt,
  parentFolder,
  parseTrustStore,
  removeTrusted,
  serializeTrustStore,
  type TrustStore,
  trustedFolders,
} from './workspace-trust';

const empty: TrustStore = { trusted: [] };

describe('workspace trust store', () => {
  it('nothing is trusted by default', () => {
    expect(isTrusted(empty, 'C:\\w\\repo', 'win32')).toBe(false);
    expect(isTrusted(empty, '/w/repo', 'linux')).toBe(false);
  });

  it('a trusted folder covers itself and its descendants, not its siblings', () => {
    const s = addTrusted(empty, '/w/repo', 'linux');
    expect(isTrusted(s, '/w/repo', 'linux')).toBe(true);
    expect(isTrusted(s, '/w/repo/mod/sub', 'linux')).toBe(true);
    expect(isTrusted(s, '/w/repo2', 'linux')).toBe(false);
    expect(isTrusted(s, '/w', 'linux')).toBe(false);
  });

  it('trusting a parent trusts every child under it', () => {
    const s = addTrusted(empty, 'G:\\awby\\projects', 'win32');
    expect(isTrusted(s, 'G:\\awby\\projects\\conduit', 'win32')).toBe(true);
    expect(isTrusted(s, 'G:\\awby\\other', 'win32')).toBe(false);
  });

  it('win32 is canonical and case-insensitive; linux is case-sensitive', () => {
    const w = addTrusted(empty, 'g:/Awby/Repo/', 'win32');
    expect(w.trusted).toEqual(['G:\\Awby\\Repo']);
    expect(isTrusted(w, 'G:\\awby\\repo\\x', 'win32')).toBe(true);
    const l = addTrusted(empty, '/w/Repo', 'linux');
    expect(isTrusted(l, '/w/repo', 'linux')).toBe(false);
  });

  it('adding is idempotent and removal matches any spelling of the same folder', () => {
    let s = addTrusted(empty, 'C:\\w\\repo', 'win32');
    s = addTrusted(s, 'c:/W/REPO', 'win32');
    expect(s.trusted).toHaveLength(1);
    s = removeTrusted(s, 'c:\\w\\Repo\\', 'win32');
    expect(s.trusted).toEqual([]);
  });

  it('removing a child does not untrust it while a trusted parent still covers it', () => {
    let s = addTrusted(empty, '/w', 'linux');
    s = addTrusted(s, '/w/repo', 'linux');
    s = removeTrusted(s, '/w/repo', 'linux');
    expect(isTrusted(s, '/w/repo', 'linux')).toBe(true);
  });

  it('never mutates its input', () => {
    const s = Object.freeze({ trusted: Object.freeze(['/a']) as unknown as string[] });
    addTrusted(s, '/b', 'linux');
    removeTrusted(s, '/a', 'linux');
    expect(s.trusted).toEqual(['/a']);
  });

  it('only absolute paths without . or .. segments are admitted', () => {
    expect(addTrusted(empty, 'relative/dir', 'linux').trusted).toEqual([]);
    expect(addTrusted(empty, '/w/../etc', 'linux').trusted).toEqual([]);
    expect(addTrusted(empty, 'C:repo', 'win32').trusted).toEqual([]);
    expect(isTrusted({ trusted: ['/w'] }, '/w/../etc', 'linux')).toBe(false);
  });

  it('parentFolder is the directory above, null at a root', () => {
    expect(parentFolder('G:\\awby\\projects\\conduit', 'win32', 'C:\\Users\\n')).toBe(
      'G:\\awby\\projects',
    );
    expect(parentFolder('/home/n/code/repo', 'linux', '/home/n')).toBe('/home/n/code');
    expect(parentFolder('G:\\', 'win32', 'C:\\Users\\n')).toBeNull();
    expect(parentFolder('/', 'linux', '/home/n')).toBeNull();
  });

  it('never offers a filesystem root or the home directory as the parent to trust', () => {
    expect(parentFolder('G:\\repo', 'win32', 'C:\\Users\\n')).toBeNull();
    expect(parentFolder('/repo', 'linux', '/home/n')).toBeNull();
    expect(parentFolder('\\\\srv\\share\\repo', 'win32', 'C:\\Users\\n')).toBeNull();
    expect(parentFolder('/home/n/repo', 'linux', '/home/n')).toBeNull();
    expect(parentFolder('c:\\users\\N\\repo', 'win32', 'C:\\Users\\n\\')).toBeNull();
    expect(parentFolder('/home/n/repo', 'linux', '/home/N')).toBe('/home/n');
  });

  it('never offers a parent that contains the home directory (every user’s home)', () => {
    expect(parentFolder('C:\\Users\\n', 'win32', 'C:\\Users\\n')).toBeNull();
    expect(parentFolder('/home/n', 'linux', '/home/n')).toBeNull();
    expect(parentFolder('/Users/n', 'darwin', '/Users/n')).toBeNull();
    expect(parentFolder('D:\\data\\home', 'win32', 'D:\\data\\home\\n')).toBeNull();
    expect(parentFolder('C:\\Users\\n\\code\\repo', 'win32', 'C:\\Users\\n')).toBe(
      'C:\\Users\\n\\code',
    );
  });

  it('a \\\\?\\ long-path spelling is the same folder, so it cannot slip past the bounds', () => {
    expect(parentFolder('\\\\?\\C:\\Users\\n\\repo', 'win32', 'C:\\Users\\n')).toBeNull();
    expect(parentFolder('\\\\?\\C:\\Users\\n', 'win32', 'C:\\Users\\n')).toBeNull();
    const s = addTrusted({ trusted: [] }, '\\\\?\\c:\\w\\repo', 'win32');
    expect(s.trusted).toEqual(['C:\\w\\repo']);
    expect(isTrusted(s, 'C:\\w\\repo\\x', 'win32')).toBe(true);
  });

  it('parse drops anything that is not a trusted-folder list and round-trips the rest', () => {
    expect(parseTrustStore('not json', 'linux')).toEqual(empty);
    expect(parseTrustStore('{"trusted": "x"}', 'linux')).toEqual(empty);
    expect(parseTrustStore('{"trusted": ["/w", 3, "rel", "/w/../x"]}', 'linux')).toEqual({
      trusted: ['/w'],
    });
    const s = addTrusted(empty, 'C:\\a b\\c', 'win32');
    expect(parseTrustStore(serializeTrustStore(s), 'win32')).toEqual(s);
  });
});

describe('a trusted link', () => {
  const link = { path: '/p/link', real: '/real/project' };
  const linked = addTrustedLink(empty, link, 'linux');

  it('is one entry in the list and covers both folders', () => {
    expect(trustedFolders(linked)).toEqual(['/p/link']);
    expect(isTrusted(linked, '/p/link/a', 'linux')).toBe(true);
    expect(isTrusted(linked, '/real/project/a', 'linux')).toBe(true);
  });

  it('takes its real folder along when it goes', () => {
    const s = removeTrusted(linked, '/p/link', 'linux');
    expect(isTrusted(s, '/p/link', 'linux')).toBe(false);
    expect(isTrusted(s, '/real/project', 'linux')).toBe(false);
  });

  it.each(['before', 'after'])('leaves a real folder that was trusted %s it, by itself', (when) => {
    const both =
      when === 'before'
        ? addTrustedLink(addTrusted(empty, link.real, 'linux'), link, 'linux')
        : addTrusted(linked, link.real, 'linux');
    expect(trustedFolders(both).toSorted()).toEqual(['/p/link', '/real/project']);
    const s = removeTrusted(both, '/p/link', 'linux');
    expect(trustedFolders(s)).toEqual(['/real/project']);
    expect(isTrusted(s, '/p/link', 'linux')).toBe(false);
  });

  it('goes too when trust is removed from the real folder, or that would still be trusted', () => {
    const both = addTrusted(linked, link.real, 'linux');
    expect(trustedFolders(removeTrusted(both, link.real, 'linux'))).toEqual([]);
  });

  it('replaces what the same link led to before, also an entry without a real folder', () => {
    const old = addTrusted(empty, '/p/link', 'linux');
    const s = addTrustedLink(
      addTrustedLink(old, link, 'linux'),
      { ...link, real: '/real/b' },
      'linux',
    );
    expect(trustedFolders(s)).toEqual(['/p/link']);
    expect(isTrusted(s, '/real/project', 'linux')).toBe(false);
    expect(isTrusted(s, '/real/b', 'linux')).toBe(true);
  });

  it('trusts its name only for as long as that leads to the folder it was trusted for', () => {
    expect(isTrustedAt(linked, '/p/link/a', '/real/project/a', 'linux')).toBe(true);
    expect(isTrustedAt(linked, '/real/project', '/real/project', 'linux')).toBe(true);
    expect(isTrustedAt(linked, '/p/link', '/p/link', 'linux')).toBe(false);
    expect(isTrustedAt(linked, '/p/link', '/real/other', 'linux')).toBe(false);
    const plain = addTrusted(linked, '/p/link', 'linux');
    expect(plain).toEqual({ trusted: ['/p/link'] });
    expect(isTrustedAt(plain, '/p/link', '/p/link', 'linux')).toBe(true);
  });

  it('survives the file, which holds nothing half', () => {
    expect(parseTrustStore(serializeTrustStore(linked), 'linux')).toEqual(linked);
    const raw = JSON.stringify({
      trusted: [],
      links: [{ path: '/p' }, { path: '/p', real: 'x' }, 1],
    });
    expect(parseTrustStore(raw, 'linux')).toEqual(empty);
    expect(parseTrustStore('{"trusted":[],"links":3}', 'linux')).toEqual(empty);
  });
});
