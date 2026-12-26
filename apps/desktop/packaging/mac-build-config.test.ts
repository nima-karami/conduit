import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import packaging from './electron-builder.json';

interface DocumentType {
  CFBundleTypeRole: string;
  LSHandlerRank: string;
  LSItemContentTypes?: string[];
  CFBundleTypeExtensions?: string[];
}
const build: typeof packaging & {
  afterPack?: string;
  mac: { files?: string[]; extendInfo?: { CFBundleDocumentTypes: DocumentType[] } };
} = packaging;
const types = build.mac.extendInfo?.CFBundleDocumentTypes ?? [];

describe('Mac build config', () => {
  it('names the files a release publishes', () => {
    expect(build.mac.artifactName).toBe('${productName}-${version}-mac-arm64.${ext}');
  });

  it('signs in our hook, not in electron-builder', () => {
    expect(build.mac.identity).toBeNull();
    expect(build.mac.hardenedRuntime).toBe(false);
    expect(build.afterPack).toBe('./apps/desktop/packaging/mac-sign.mjs');
    expect(existsSync(join(__dirname, '../../..', build.afterPack ?? ''))).toBe(true);
  });

  it('offers Conduit as an alternate editor only', () => {
    expect(types.length).toBeGreaterThan(0);
    for (const type of types) {
      expect(type).toMatchObject({ CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate' });
      // macOS ignores the extensions of an entry that also names content types.
      expect(Boolean(type.LSItemContentTypes) && Boolean(type.CFBundleTypeExtensions)).toBe(false);
    }
  });

  it('opens folders, text and the source files macOS has no text type for', () => {
    expect(types.flatMap((t) => t.LSItemContentTypes ?? [])).toEqual(
      expect.arrayContaining(['public.folder', 'public.text']),
    );
    const extensions = types.flatMap((t) => t.CFBundleTypeExtensions ?? []);
    expect(extensions).toEqual(expect.arrayContaining(['ts', 'tsx', 'md', 'toml', 'rs', 'go']));
  });

  it('packages the status icon on the Mac only', () => {
    expect(build.mac.files).toEqual(['apps/desktop/assets/mac/*.png']);
    expect(JSON.stringify([build.files, build.win, build.linux])).not.toContain(
      'apps/desktop/assets/mac',
    );
  });

  it('keeps the Windows and Linux artifact names', () => {
    expect(build.artifactName).toBe('${productName}-Setup-${version}.${ext}');
    expect(build.linux.artifactName).toBe('${productName}-${version}-linux-x64.${ext}');
  });
});
