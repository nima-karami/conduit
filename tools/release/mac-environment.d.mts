import type { Run } from '../../apps/desktop/packaging/mac-signature.mjs';

export const ENVIRONMENT: string;
export function describeProtection(repo: string): string[];
export function environmentState(repo: string, run: Run): 'missing' | 'protected';
export function createEnvironment(repo: string, run: Run): void;
export function releaseReadiness(options: { repo: string; signingFile: string; run: Run }): {
  ready: boolean;
  reason?: string;
};
