import { describe, expect, it } from 'vitest';
import { readOldFile } from './old-link-files';

const link = { machineId: 'm-4bb06f8e', name: 'Laptop', serverKey: 'ignored' };
const entry = {
  addresses: ['grace@m-0000000b'],
  message: { subject: 'hello', body: 'body', attachments: [{ name: 'a.txt', data: 'aGk=' }] },
};

describe('files the old links left', () => {
  it.each([1, 2, 3, 4])('reads names from links.json version %i', (version) => {
    const text = JSON.stringify({ version, links: [{ ...link, machine: { os: 'macos' } }] });
    expect(readOldFile('network/links.json', text)).toEqual({
      links: [{ machineId: link.machineId, name: 'Laptop', machine: { os: 'macos' } }],
    });
  });

  it.each([1, 2])('reads recipients and text from outbox.json version %i', (version) => {
    const read = readOldFile('network/outbox.json', JSON.stringify({ version, entries: [entry] }));
    expect(read?.entries[0]).toMatchObject({
      addresses: entry.addresses,
      message: { body: 'body', attachments: [{ name: 'a.txt' }] },
    });
  });

  it.each([
    ['bad JSON', '['],
    ['no version', JSON.stringify({ links: [] })],
    ['version 0', JSON.stringify({ version: 0, links: [] })],
    ['a string version', JSON.stringify({ version: '1', links: [] })],
    ['a newer version', JSON.stringify({ version: 5, links: [] })],
    ['no links', JSON.stringify({ version: 3 })],
    ['one row without a name', JSON.stringify({ version: 3, links: [link, { machineId: 'm-1' }] })],
    [
      'an unknown system',
      JSON.stringify({ version: 3, links: [{ ...link, machine: { os: 'plan9' } }] }),
    ],
  ])('keeps a file with %s', (_name, text) => {
    expect(readOldFile('network/links.json', text)).toBeNull();
  });

  it('keeps an outbox with one damaged message', () => {
    const entries = [entry, { ...entry, message: { ...entry.message, body: undefined } }];
    expect(readOldFile('network/outbox.json', JSON.stringify({ version: 2, entries }))).toBeNull();
  });
});
