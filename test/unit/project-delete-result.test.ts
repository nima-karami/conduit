import { describe, expect, it } from 'vitest';
import { projectDeleteFailure } from '../../electron/project-delete-result';
import { ServerCallError } from '../../electron/server-client';

describe('projectDeleteFailure', () => {
  it.each([
    'Could not save sessions before deleting the space',
    'Could not delete the space. Its sessions stayed in the space.',
    'Space deletion partly completed. Its sessions left the space. The space still exists.',
  ])('keeps the domain message %s', (message) => {
    expect(projectDeleteFailure(new ServerCallError('unavailable', message))).toEqual({
      ok: false,
      reason: 'delete-failed',
      message,
    });
  });

  it.each(['disconnected', 'timeout'] as const)('omits transport details for %s', (kind) => {
    expect(projectDeleteFailure(new ServerCallError(kind, 'pipe detail'))).toEqual({
      ok: false,
      reason: 'server-unavailable',
    });
  });

  it.each([
    new ServerCallError('unavailable', 'store-unavailable'),
    new ServerCallError('unavailable', 'storage detail'),
    new ServerCallError('invalid', 'protocol detail'),
    new Error('filesystem detail'),
  ])('uses fixed copy for %s', (error) => {
    expect(projectDeleteFailure(error)).toEqual({
      ok: false,
      reason: 'delete-failed',
      message: "Couldn't delete the space.",
    });
  });
});
