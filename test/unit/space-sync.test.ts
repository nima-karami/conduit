import { describe, expect, it } from 'vitest';
import {
  clockOf,
  isSpaceSyncBody,
  recordsOf,
  type SpaceBook,
  type SpaceRecord,
  spaceDigest,
  wireName,
} from '../../src/space-sync.js';

const stamp = { n: 0, by: 'a' };
const live: SpaceRecord = { ids: ['x'], name: 'Work', stamp, deleted: false, fresh: true };
const dead: SpaceRecord = { ids: ['y'], name: '', stamp, deleted: true, fresh: false };
const body = (...records: SpaceRecord[]) => ({ first: true, records });

describe('space sync wire contract', () => {
  it('accepts every cap at once', () => {
    const caps = {
      ids: Array.from({ length: 16 }, (_, i) => String(i).padStart(64, 'x')),
      stamp: { n: Number.MAX_SAFE_INTEGER, by: 'a'.repeat(64) },
    };
    expect(
      isSpaceSyncBody(
        body(
          ...Array.from({ length: 500 }, () => ({ ...live, ...caps, name: 'a'.repeat(80) })),
          ...Array.from({ length: 1000 }, () => ({ ...dead, ...caps })),
        ),
      ),
    ).toBe(true);
  });

  it.each([
    ['501 live', body(...Array<SpaceRecord>(501).fill(live))],
    ['1001 deleted', body(...Array<SpaceRecord>(1001).fill(dead))],
    ['no ids', body({ ...live, ids: [] })],
    ['17 ids', body({ ...live, ids: Array.from({ length: 17 }, (_, i) => String(i)) })],
    ['repeated id', body({ ...live, ids: ['x', 'x'] })],
    ['long id', body({ ...live, ids: ['x'.repeat(65)] })],
    ['empty id', body({ ...live, ids: [''] })],
    ['long name', body({ ...live, name: 'a'.repeat(81) })],
    ['empty live name', body({ ...live, name: '' })],
    ['deleted name', body({ ...dead, name: 'Work' })],
    ['fresh deletion', body({ ...dead, fresh: true })],
    ['negative stamp', body({ ...live, stamp: { ...stamp, n: -1 } })],
    ['fractional stamp', body({ ...live, stamp: { ...stamp, n: 1.5 } })],
    ['unsafe stamp', body({ ...live, stamp: { ...stamp, n: 2 ** 53 } })],
    ['string stamp', { first: true, records: [{ ...live, stamp: { ...stamp, n: '1' } }] }],
    ['empty author', body({ ...live, stamp: { ...stamp, by: '' } })],
    ['long author', body({ ...live, stamp: { ...stamp, by: 'a'.repeat(65) } })],
    ['control in id', body({ ...live, ids: ['a\u0000'] })],
    ['control in name', body({ ...live, name: 'a\u007f' })],
    ['control in author', body({ ...live, stamp: { ...stamp, by: 'a\u0085' } })],
    ['missing body key', { records: [] }],
    ['extra body key', { ...body(), extra: true }],
    ['missing record key', { first: true, records: [{ ...live, fresh: undefined }] }],
    ['extra record key', { first: true, records: [{ ...live, extra: true }] }],
    ['missing stamp key', { first: true, records: [{ ...live, stamp: { n: 0 } }] }],
    ['extra stamp key', body({ ...live, stamp: { ...stamp, ...{ extra: true } } })],
  ])('refuses %s', (_label, value) => {
    expect(isSpaceSyncBody(value)).toBe(false);
  });

  it('ignores order and fresh in the digest', () => {
    expect(spaceDigest([live, dead])).toBe(spaceDigest([dead, { ...live, fresh: false }]));
    expect(spaceDigest([live])).not.toBe(spaceDigest([{ ...live, name: 'Home' }]));
  });

  it('counts tombstones in the clock', () => {
    expect(
      clockOf({ spaces: [], peers: [], tombstones: [{ ids: ['x'], stamp: { n: 8, by: 'a' } }] }),
    ).toBe(8);
  });

  it('leaves held spaces and the 501st space out of records', () => {
    const book: SpaceBook = {
      spaces: Array.from({ length: 502 }, (_, order) => ({
        id: String(order),
        sharedIds: [String(order)],
        order,
        name: 'Work',
        stamp,
        fresh: false,
        ...(order === 0 ? { held: { by: 'a' } } : {}),
      })),
      peers: [],
      tombstones: [],
    };
    const records = recordsOf(book);
    expect(records).toHaveLength(500);
    expect(records[0]?.ids).toEqual(['1']);
    expect(records.at(-1)?.ids).toEqual(['500']);
  });

  it('normalizes names into parsable records without cutting a surrogate pair', () => {
    expect(wireName('x'.repeat(120))).toHaveLength(80);
    expect(wireName('x'.repeat(79) + '😀')).toBe('x'.repeat(79));
    expect(wireName(' \t ')).toBe('Untitled project');
    for (let i = 0; i < 128; i++) {
      const book: SpaceBook = {
        spaces: [String.fromCharCode(i), '', 'x'.repeat(i), 'a  b'].map((name, order) => ({
          id: String(order),
          sharedIds: [String(order)],
          order,
          name,
          stamp,
          fresh: false,
        })),
        peers: [],
        tombstones: [{ ids: ['old'], stamp }],
      };
      expect(isSpaceSyncBody(body(...recordsOf(book)))).toBe(true);
    }
  });
});
