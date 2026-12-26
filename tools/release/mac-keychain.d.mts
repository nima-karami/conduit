import type { Run } from '../../apps/desktop/packaging/mac-signature.mjs';

export function assertPassword(password: string): void;
export function createKeychain(options: {
  keychain: string;
  p12: string;
  password: string;
  sha256: string;
  run?: Run;
  env?: Record<string, string | undefined>;
}): void;
export function deleteKeychain(keychain: string, run?: Run): void;
export function createFromSecrets(options: {
  keychain: string;
  signingFile: string;
  env: Record<string, string | undefined>;
  run?: Run;
}): string;
