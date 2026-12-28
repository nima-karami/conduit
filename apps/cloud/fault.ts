import type { NetworkFailure } from '@conduit/protocol/network/result';
import { cloudLog, type Place } from './log';

export function reportFault(
  place: Place,
  error: unknown,
  fields?: Record<string, unknown>,
): NetworkFailure {
  cloudLog.event(`${place}.fault`, fields, error);
  return { ok: false, error: 'cloud_unreachable' };
}
