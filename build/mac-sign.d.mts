import type { Run } from './mac-signature.mjs';

export function signingInput(
  env: Record<string, string | undefined>,
): { keychain: string; sha256: string } | null;
export function signTargets(app: string): string[];
export default function signMacApp(
  context: {
    electronPlatformName: string;
    appOutDir: string;
    packager: { appInfo: { productFilename: string } };
  },
  deps?: {
    env?: Record<string, string | undefined>;
    run?: Run;
    log?: (line: string) => void;
  },
): Promise<void>;
