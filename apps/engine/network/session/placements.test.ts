import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Directory } from '@conduit/protocol/network/directory';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createAgreements } from './agreements';
import { createPlacements } from './placements';

const [owner, bob, carol, machine, shop, other] = Array.from({ length: 6 }, () => randomUUID());
const project: Record<string, string> = { [shop]: 'p-shop', [other]: 'p-other' };
function setup(at: string | null = 'p-shop') {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  const agreements = createAgreements({ db, owner, sees: () => false, unsaved: vi.fn() });
  const session = { id: 's1', project: at };
  const move = vi.fn((_id: string, to: string | null) => {
    session.project = to;
  });
  const report = vi.fn();
  const placements = createPlacements({
    machine,
    owner,
    agreements,
    sessions: () => [session],
    spaceOf: (id) => Object.keys(project).find((space) => project[space] === id) ?? null,
    projectFor: async (space) => project[space],
    move,
    report,
  });
  /** What the Cloud lists: the session in this space, and who is in "shop". */
  const listed = (space: string | null, people = [owner, bob]) => {
    const entry = { machine, session: 's1', space } as Directory['sessions'][number];
    const spaces = [
      { id: shop, network: owner, name: 'shop', owner, people },
      { id: other, network: owner, name: 'other', owner, people: [owner] },
    ];
    return { sessions: [entry], spaces, people: [] };
  };
  const arrive = (space: string | null, agreed: string[] = []) => {
    placements.arrived(new Map([['s1', { space, agreed }]]));
    return placements.reported();
  };
  return { agreements, placements, session, move, report, listed, arrive };
}

it('takes a session out only when the Cloud leaves it out again after another report', async () => {
  const s = setup();
  const first = s.arrive(shop, [bob]);
  await s.placements.settle(s.listed(null), first);
  // The same report again says nothing new.
  await s.placements.settle(s.listed(null), first);
  expect(s.move).not.toHaveBeenCalled();
  expect(s.report).toHaveBeenCalled();
  await s.placements.settle(s.listed(null), s.arrive(shop, [bob]));
  expect(s.move).toHaveBeenCalledExactlyOnceWith('s1', null);
});
it('one that waits for its people is not taken out, however often it is left out', async () => {
  const s = setup();
  const both = [owner, bob, carol];
  for (let i = 0; i < 3; i++)
    await s.placements.settle(s.listed(null, both), s.arrive(shop, [bob]));
  // Carol left after a report, and the next one lets it in.
  await s.placements.settle(s.listed(null), s.arrive(shop, [bob]));
  await s.placements.settle(s.listed(shop), s.arrive(shop, [bob]));
  await s.placements.settle(s.listed(null), s.arrive(shop, [bob]));
  expect(s.move).not.toHaveBeenCalled();
});
it('an answer from before a move here does not undo it', async () => {
  const s = setup();
  const said = s.arrive(shop, [bob]);
  s.session.project = 'p-other';
  await s.placements.settle(s.listed(shop), said);
  expect(s.move).not.toHaveBeenCalled();
  // Asked for before the report of that move arrived.
  s.arrive(other);
  await s.placements.settle(s.listed(shop), said);
  expect(s.move).not.toHaveBeenCalled();
  expect(s.placements.differs(s.listed(shop))).toBe(true);
  await s.placements.settle(s.listed(other), s.placements.reported());
  expect(s.session.project).toBe('p-other');
});
it('follows a move made on the Dashboard, with whoever is there agreed to', async () => {
  const s = setup(null);
  await s.placements.settle(s.listed(shop), s.arrive(null));
  expect(s.move).toHaveBeenCalledExactlyOnceWith('s1', 'p-shop');
  expect(s.agreements.agreedTo('s1', shop)).toEqual([bob]);
  // Someone invited since is in the list by the next report.
  await s.placements.settle(s.listed(shop, [owner, bob, carol]), s.arrive(shop, [bob]));
  expect(s.agreements.agreedTo('s1', shop)).toEqual([bob, carol]);
});
it('a space that is gone takes nobody out of its project', async () => {
  const s = setup();
  const gone = { ...s.listed(null), spaces: [] };
  for (let i = 0; i < 3; i++) await s.placements.settle(gone, s.arrive(shop, [bob]));
  expect(s.move).not.toHaveBeenCalled();
});
it('forgets who was agreed to once the session is in no space here', async () => {
  const s = setup(null);
  s.agreements.agree('s1', shop, [bob]);
  s.agreements.agree('closed', shop, [bob]);
  await s.placements.settle(s.listed(null), s.arrive(null));
  expect(s.agreements.sessions()).toEqual([]);
});

it('shares an agent opened beside another only with named confirmations and machine viewers', () => {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  const machineViewer = randomUUID();
  const deps = {
    db,
    owner,
    sees: (person: string, session: string | null) =>
      person === machineViewer || (person === bob && session === 'source'),
    unsaved: vi.fn(),
  };
  const before = createAgreements(deps);
  before.heard({
    people: [],
    spaces: [
      { id: shop, network: owner, name: 'shop', owner, people: [owner, bob, carol, machineViewer] },
    ],
  });
  before.agree('source', shop, [bob, carol, machineViewer], [carol]);
  const afterRestart = createAgreements(deps);
  afterRestart.openedBeside('child', 'source', shop);
  expect(afterRestart.gains('child', shop)).toEqual([{ id: bob, name: 'Someone' }]);
  expect(afterRestart.agreeing('child', shop, [])).toEqual([carol, machineViewer]);
  afterRestart.agree('child', shop, [bob, carol, machineViewer], [bob]);
  afterRestart.openedBeside('grandchild', 'child', shop);
  expect(afterRestart.agreeing('grandchild', shop, [])).toEqual([bob, carol, machineViewer]);
});
