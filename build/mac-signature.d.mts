export type Run = (
  command: string,
  args: string[],
  options?: { input?: string; output?: 'stdout' | 'stderr' },
) => string;
export interface SigningRecord {
  commonName: string;
  sha256: string;
  notAfter: string;
}
export const BUNDLED_BINARIES: readonly string[];
export const run: Run;
export function certificateHashes(pem: string): { sha256: string; sha1: string }[];
export function readSigningRecord(file: string): SigningRecord;
export function leafSha256(target: string, run: Run): string;
export function checkSignedApp(options: { app: string; sha256: string; run: Run }): void;
export function checkReleaseApp(options: { app: string; sha256: string; run: Run }): void;
