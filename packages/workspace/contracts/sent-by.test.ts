import { expect, it } from 'vitest';
import { HOST_RULES } from './host-rules';
import { sentBy } from './sent-by';

const types = Object.entries(HOST_RULES);

it('keeps here exactly what an engine does not handle', () => {
  expect(types.filter(([type]) => sentBy({ type }) === 'here').map(([type]) => type)).toEqual(
    types.filter(([, rule]) => rule.owner !== 'engine').map(([type]) => type),
  );
});

/** Someone did these, whatever they are called: a silent refusal would look like it worked. */
it('never hides that a change was refused', () => {
  const changes = ['files.write', 'git.write', 'session.edit', 'session.start', 'stop', 'answer'];
  const hidden = types.filter(
    ([type, rule]) =>
      rule.owner === 'engine' && changes.includes(rule.action) && sentBy({ type }) === 'app',
  );
  expect(hidden).toEqual([]);
});

it('knows no message that does not exist', () => {
  for (const type of ['nope', 'toString', 1, null, undefined]) expect(sentBy({ type })).toBeNull();
});

it('hides a failed read only when the app sent it by itself', () => {
  for (const type of ['readFile', 'readDir', 'readDiff', 'requestProject']) {
    expect(sentBy({ type }), type).toBe('person');
    expect(sentBy({ type, auto: true }), type).toBe('app');
    expect(sentBy({ type, auto: false }), type).toBe('person');
  }
  // Only the Refresh and Retry buttons send it.
  expect(sentBy({ type: 'repo:refresh' })).toBe('person');
  for (const none of [null, undefined, 'readFile', 1]) expect(sentBy(none)).toBeNull();
});

/** The window says it by itself, so a send that fails is nothing to tell its person. */
it('takes a window saying it is looked at as the app’s own message', () => {
  expect(sentBy({ type: 'window:focus', focused: true })).toBe('app');
});
