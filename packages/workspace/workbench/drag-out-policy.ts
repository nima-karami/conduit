import type { HostPlatform } from '@conduit/workspace/lsp-binary';

// win32 is S0 F4's verdict: PASS (docs/runs/2026-09-24-os-drag-out/s0-spike.md). The e2e's
// WIN32_OS_CLIPBOARD mirrors it; flip both together.
const OS_FILE_CLIPBOARD: Readonly<Record<HostPlatform, boolean>> = {
  win32: true,
  darwin: true,
  linux: false,
};

// CON-126 accepts the Windows main-thread pause measured in S0 F2.
export const DRAG_OUT_MODE = {
  win32: 'native',
  linux: 'native',
  darwin: 'native',
} as const satisfies Readonly<Record<HostPlatform, 'native'>>;
/** S0 F5: will-download fires for a DownloadURL drop and preventDefault stops it, so the host can
 *  gate it (apps/desktop/main/files/drag-out-host.ts allowDownload). */
export const DOWNLOAD_URL_GATED = true;

export const OS_CLIPBOARD_TIMEOUT_MS = 10_000;
/** One write in flight plus the one pending behind it (apps/desktop/main/files/os-file-clipboard.ts), with margin. */
export const OS_CLIPBOARD_REPLY_TIMEOUT_MS = 2 * OS_CLIPBOARD_TIMEOUT_MS + 5_000;

export function osFileClipboardSupported(platform: HostPlatform): boolean {
  return OS_FILE_CLIPBOARD[platform];
}

export function platformFromNavigator(navPlatform: string): HostPlatform {
  if (/^Win/.test(navPlatform)) return 'win32';
  if (/^Mac/.test(navPlatform)) return 'darwin';
  return 'linux';
}
