import type { Run } from '../../apps/desktop/packaging/mac-signature.mjs';

export interface SigningPlace {
  name: string;
  ref: { name: string; type: 'tag' | 'branch' };
  approved: boolean;
}
export const RELEASES: SigningPlace;
export const PREVIEWS: SigningPlace;
export function describeProtection(repo: string, place?: SigningPlace): string[];
export function environmentState(
  repo: string,
  run: Run,
  place?: SigningPlace,
): 'missing' | 'protected';
export function assertMainIsProtected(repo: string, run: Run): void;
export function createEnvironment(repo: string, run: Run, place?: SigningPlace): void;
export function releaseReadiness(options: {
  repo: string;
  signingFile: string;
  run: Run;
  place?: SigningPlace;
}): {
  ready: boolean;
  reason?: string;
};
