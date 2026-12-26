import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it } from 'vitest';
import { MACHINES, PEOPLE } from '../dashboard/network.fake';
import { browserTabs } from './browser-tabs';

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

const agent = qualify(MACHINES.laptop, 'agent');
const tabs = (file: string) => ({
  agents: [agent],
  selected: agent,
  docs: [
    { kind: 'file' as const, path: qualify(MACHINES.laptop, file), sessionId: agent, active: true },
  ],
});

it('starts a fresh tab from the last saved set and refreshes each tab independently', () => {
  const shared = memory(),
    one = memory(),
    two = memory();
  const first = browserTabs(PEOPLE.alex, shared, one);
  first.load();
  first.save(tabs('/first.ts'));
  const second = browserTabs(PEOPLE.alex, shared, two);
  expect(second.load()).toEqual(tabs('/first.ts'));
  second.save(tabs('/second.ts'));
  expect(browserTabs(PEOPLE.alex, shared, one).load()).toEqual(tabs('/first.ts'));
  expect(browserTabs(PEOPLE.alex, shared, memory()).load()).toEqual(tabs('/second.ts'));
  expect(browserTabs(PEOPLE.sam, shared, one).load().docs).toEqual([]);
});

it('signing out stops a stale tab from restoring or republishing its saved files', () => {
  const shared = memory(),
    one = memory(),
    two = memory();
  const first = browserTabs(PEOPLE.alex, shared, one);
  first.load();
  first.save(tabs('/first.ts'));
  const second = browserTabs(PEOPLE.alex, shared, two);
  second.load();
  second.save(tabs('/second.ts'));
  first.clear();
  second.save(tabs('/should-not-return.ts'));
  expect(browserTabs(PEOPLE.alex, shared, two).load().docs).toEqual([]);
  expect(browserTabs(PEOPLE.alex, shared, memory()).load().docs).toEqual([]);
});

it('discards a file whose qualified path points to another machine', () => {
  const shared = memory();
  const own = memory();
  const store = browserTabs(PEOPLE.alex, shared, own);
  store.load();
  const saved = tabs('/right.ts');
  store.save({
    ...saved,
    docs: [
      ...saved.docs,
      { ...saved.docs[0], path: qualify(MACHINES.workstation, '/wrong.ts') },
      { ...saved.docs[0], path: '/local.ts' },
    ],
  });
  expect(browserTabs(PEOPLE.alex, shared, own).load()).toEqual(saved);
});

it('brings back the web page an agent opened, as the address it was asked for', () => {
  const shared = memory(),
    own = memory();
  const saved = {
    agents: [agent],
    selected: agent,
    docs: [
      { kind: 'web' as const, path: 'http://127.0.0.1:5173/', sessionId: agent, active: true },
    ],
  };
  const first = browserTabs(PEOPLE.alex, shared, own);
  first.load();
  first.save(saved);
  expect(browserTabs(PEOPLE.alex, shared, own).load()).toEqual(saved);
});
