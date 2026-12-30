import { networkErrorCode } from '@conduit/protocol/network/result';
import * as mini from '@conduit/protocol/zod-mini';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import * as z from 'zod';
import { createCloudLog, declaredRoutes, type EventName, events } from './log';

function collect(now: () => number = () => 0) {
  const lines: string[] = [];
  const log = createCloudLog({ version: '1.2.3', now, write: (line) => void lines.push(line) });
  return { log, lines, records: () => lines.map((line) => JSON.parse(line)) };
}
const refusal = { route: 'unmatched', result: 'not_found', status: 404, durationMs: 1 };

describe('the Cloud log', () => {
  it.each(Object.keys(events) as EventName[])('writes %s under its declared name', (name) => {
    const { log, records } = collect();
    log.event(name);
    expect(records()).toEqual([
      expect.objectContaining({
        event: name,
        severity: events[name].level.toUpperCase(),
        service: 'conduit-cloud',
        version: '1.2.3',
      }),
    ]);
  });

  it('drops and counts an undeclared field, a wrong kind and an unknown choice', () => {
    const { log, lines, records } = collect();
    log.event('request.refused', {
      ...refusal,
      person: 'undeclared-value',
      __proto__x: 'undeclared-value',
      durationMs: 'wrong-kind',
      result: 'unknown-choice',
      route: 'GET unknown-choice',
    });
    log.event('health.summary', {
      requests: Number.NaN,
      errorGroups: [{ group: 'not an id', count: 1, extra: 'undeclared-value' }],
    });
    expect(records()[0].attributes).toEqual({ status: 404 });
    expect(records()[1].attributes).toEqual({ errorGroups: [{ count: 1 }] });
    expect(lines.join()).not.toMatch(/undeclared-value|wrong-kind|unknown-choice|not an id/);
    expect(log.counted().droppedFields).toBe(8);
    expect(log.counted().droppedFields).toBe(0);
  });

  it('writes 11 records that add up to 500 for 500 refusals of one kind', () => {
    let now = 0;
    const { log, records } = collect(() => now);
    for (let i = 0; i < 500; i++) log.event('request.refused', refusal);
    now = 60_000;
    log.close();
    expect(records()).toHaveLength(11);
    const count = records().reduce((sum, r) => sum + (r.attributes.repeats ?? 1), 0);
    expect(count).toBe(500);
  });

  it('holds a flood over many routes and results to 60 lines a minute, and counts every request', () => {
    const routes = Array.from({ length: 30 }, (_, i) => `GET flood/${i}`);
    for (const route of routes) declaredRoutes.add(route);
    onTestFinished(() => {
      for (const route of routes) declaredRoutes.delete(route);
    });
    let now = 0;
    const { log, records } = collect(() => now);
    const flood = () => {
      // Few enough kinds at a time that each has repeats to count.
      for (const route of routes)
        for (const result of networkErrorCode.options.slice(0, 5))
          for (let i = 0; i < 20; i++) log.event('request.refused', { ...refusal, route, result });
    };
    flood();
    const flooded = records();
    expect(flooded.length).toBeLessThanOrEqual(60);
    // It takes nothing from the other kinds.
    log.event('request.failed', { ...refusal, status: 503 });
    log.event('handler.fault', {}, new Error());
    expect(
      records()
        .slice(flooded.length)
        .map((r) => r.event),
    ).toEqual(['request.failed', 'handler.fault']);
    // The next minute opens with the flood's counts, which leave room for its own records.
    now = 60_000;
    const before = records().length;
    log.event('request.refused', { ...refusal, status: 418 });
    const later = records().slice(before);
    expect(later.filter((r) => r.attributes.repeats).length).toBeLessThanOrEqual(20);
    expect(later.at(-1).attributes.status).toBe(418);
    const written = records()
      .filter((r) => r.event === 'request.refused')
      .reduce((sum, r) => sum + (r.attributes.repeats ?? 1), 0);
    expect(written + log.counted().limitedRequests).toBe(30 * 5 * 20 + 1);
  });

  it('writes no text of an error, of its cause, or of a folder', () => {
    const { log, records, lines } = collect();
    const error = Object.assign(new Error('private-text', { cause: new Error('cause-text') }), {
      code: 'PRIVATE_CODE',
    });
    error.name = 'PrivateName';
    log.event('handler.fault', {}, error);
    log.event('handler.fault', {}, Object.assign(new TypeError('x'), { code: 'ENOENT' }));
    log.event('handler.fault', {}, 'private-thrown');
    expect(lines.join()).not.toMatch(/private-text|cause-text|PRIVATE_CODE|Private|private-thrown/);
    expect(lines.join()).not.toContain(__dirname);
    const [first, second] = records();
    expect(first.error).toMatchObject({ type: 'Error', code: 'UNKNOWN' });
    expect(first.error.cause).toEqual({ type: 'Error', code: 'UNKNOWN' });
    expect(second.error).toMatchObject({ type: 'TypeError', code: 'ENOENT' });
    expect(first.stack_trace.split('\n')[0]).toBe('fault');
    expect(first.stack_trace).toMatch(/\n {4}at .*log\.test\.ts:\d+:\d+/);
  });

  it('reports validation faults under the same type without exposing validation details', () => {
    const { log, lines, records } = collect();
    const input = { privateField: 'privateValue' };
    for (const schema of [
      z.object({ privateField: z.number('privateMessage') }),
      mini.object({ privateField: mini.number('privateMessage') }),
    ]) {
      try {
        schema.parse(input);
      } catch (error) {
        log.event('handler.fault', {}, error);
      }
    }
    expect(records().map(({ error }) => [error.type, error.code])).toEqual([
      ['ZodError', 'UNKNOWN'],
      ['ZodError', 'UNKNOWN'],
    ]);
    expect(lines.join()).not.toMatch(/privateField|privateValue|privateMessage/);
  });

  it('counts errors by group, the most frequent first', () => {
    const { log, records } = collect();
    log.event('tick.fault', {}, new RangeError('a'));
    for (let i = 0; i < 2; i++) log.event('relay.fault', {}, new TypeError('b'));
    const [tick, relay] = records();
    expect(log.counted().errorGroups).toEqual([
      { group: relay.error.group, count: 2 },
      { group: tick.error.group, count: 1 },
    ]);
  });

  it('never lets a failing output reach the caller, and counts the line', () => {
    const log = createCloudLog({
      version: '1',
      write: () => {
        throw Error('disk');
      },
    });
    expect(() => log.event('cloud.ready', { port: 1 })).not.toThrow();
    expect(() => log.close()).not.toThrow();
    expect(log.counted().droppedLines).toBe(1);
  });

  it('counts a line the output could not take', () => {
    const log = createCloudLog({ version: '1', write: () => false });
    log.event('cloud.ready', { port: 1 });
    expect(log.counted().droppedLines).toBe(1);
  });

  it('drops lines while standard output is more than 1 MB behind', () => {
    const log = createCloudLog({ version: '1' });
    const behind = vi.spyOn(process.stdout, 'writableLength', 'get').mockReturnValue(2 ** 20 + 1);
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    onTestFinished(() => void vi.restoreAllMocks());
    log.event('cloud.ready', { port: 1 });
    expect(write).not.toHaveBeenCalled();
    behind.mockReturnValue(2 ** 20);
    log.event('cloud.ready', { port: 1 });
    expect(write).toHaveBeenCalledOnce();
    expect(log.counted().droppedLines).toBe(1);
  });
});
