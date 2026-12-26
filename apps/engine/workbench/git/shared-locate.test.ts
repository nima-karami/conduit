import type { HostToWebview } from '@conduit/workspace/protocol';
import { beforeEach, expect, it, vi } from 'vitest';
import type * as repositories from './repository';
import type { WindowScope } from './scope';
import { createSharedLocate } from './shared-locate';

type Found = Awaited<ReturnType<typeof repositories.repository>>;
const looks: { d: WindowScope; finish(found: Found): void }[] = [];
vi.mock('./repository', () => ({
  repository: vi.fn((d: WindowScope) => new Promise<Found>((finish) => looks.push({ d, finish }))),
}));
const none: Found = { kind: 'none' };
const repo: Found = { kind: 'repo', top: '/w', env: {}, writeEnv: {} };
const settled = () => new Promise((resolve) => setImmediate(resolve));
beforeEach(() => void looks.splice(0));

const client = (roots: string[], owner = false) => {
  const heard: HostToWebview[] = [];
  const d: WindowScope = {
    owner,
    roots: () => roots,
    allow: () => true,
    emit: (m) => heard.push(m),
  };
  return { d, heard };
};

it('gives those who ask during a lookup one that began after they asked', async () => {
  const locate = createSharedLocate();
  const first = locate(client(['/w']).d, '/w');
  const later = [locate(client(['/w']).d, '/w'), locate(client(['/w']).d, '/w')];
  await settled();
  expect(looks).toHaveLength(1);
  looks[0].finish(none);
  expect(await first).toBe(none);
  await settled();
  expect(looks).toHaveLength(2);
  looks[1].finish(repo);
  expect(await Promise.all(later)).toEqual([repo, repo]);
  void locate(client(['/w']).d, '/w');
  expect(looks).toHaveLength(3);
});

it('shares with nobody who has other folders, nor with this computer', async () => {
  const locate = createSharedLocate();
  for (const { d } of [client(['/w']), client(['/w', '/x']), client(['/w'], true)])
    void locate(d, '/w');
  expect(looks).toHaveLength(3);
});

it('shares with nobody who has the same folders in this session and others beside it', async () => {
  const locate = createSharedLocate();
  for (const all of [['/w'], ['/w', '/x']]) {
    const { d } = client(['/w']);
    void locate({ ...d, roots: (id) => (id === undefined ? all : ['/w']) }, '/w', 'one');
  }
  expect(looks).toHaveLength(2);
});

it('tells everyone who asked what stands in the way', async () => {
  const locate = createSharedLocate();
  const [one, two, three] = [client(['/w']), client(['/w']), client(['/w'])];
  const asked = [one, two, three].map(({ d }) => locate(d, '/w'));
  const problem: HostToWebview = { type: 'error', message: 'settings' };
  for (const i of [0, 1]) {
    await settled();
    looks[i].d.emit(problem);
    looks[i].finish(none);
  }
  await Promise.all(asked);
  for (const { heard } of [one, two, three]) expect(heard).toEqual([problem]);
});
