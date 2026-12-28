import type { Run } from '../../apps/desktop/packaging/mac-signature.mjs';

export interface CertDeps {
  run: Run;
  ask: (question: string) => Promise<string>;
  askHidden: (question: string) => Promise<string>;
  log: (line: string) => void;
  repoRoot: string;
  repo: string;
  openssl?: string;
}
export function createCertificate(
  options: { backup: string; dryRun?: boolean },
  deps: CertDeps,
): Promise<void>;
export function storeSecrets(
  options: { backup: string; dryRun?: boolean; previews?: boolean },
  deps: CertDeps,
): Promise<void>;
export function createThrowaway(options: { out: string; dryRun?: boolean }, deps: CertDeps): void;
export function p12Sha256(p12: string, password: string, deps: CertDeps): string;
