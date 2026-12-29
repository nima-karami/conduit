import { expect, it } from 'vitest';
import { finality, lineEnd, networkErrorCode } from './result';

const codes = networkErrorCode.options;
it('never lets a failed call end anything', () => {
  expect(codes.filter((code) => finality(code, 'call') === 'final')).toEqual([]);
  expect(codes.filter((code) => finality(code, 'call') === 'passing')).toEqual([
    'signed_out',
    'machine_offline',
    'cloud_unreachable',
    'timeout',
    'limit',
    'stale',
    'expired',
  ]);
});
it('lets the directory, an event or the sign-in end what they decide about', () => {
  expect(codes.filter((code) => finality(code, 'authority') === 'final')).toEqual([
    'signed_out',
    'no_access',
    'remote_off',
    'session_ended',
    'not_found',
  ]);
});
it('takes the end of a line for no sign-out, and leaves every other word as it is', () => {
  expect(codes.filter((code) => lineEnd(code) !== code)).toEqual(['signed_out']);
  expect([lineEnd('signed_out'), lineEnd(null)]).toEqual(['machine_offline', 'machine_offline']);
});
