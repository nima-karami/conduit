import { split } from '@conduit/workspace/contracts/machine-id';
import { isDesktop } from '../bridge';
import { onDemand } from '../on-demand';
import { pushToast } from '../overlays/toast-store';

const download = onDemand(() =>
  import('./download-file-runtime').then(({ clearBrowserDownloads, downloadFile }) => ({
    clearBrowserDownloads,
    downloadFile,
  })),
);

export function canUseLocalFileManager(path: string) {
  return isDesktop && split(path).machine === null;
}

export async function clearBrowserDownloads() {
  if (!isDesktop) {
    const loaded = await download.load().catch(() => null);
    await loaded?.clearBrowserDownloads();
  }
}

export async function downloadFile(path: string) {
  if (split(path).machine === null) return;
  const loaded = await download.load().catch(() => {
    pushToast({
      message: "Couldn't start the download. Try again.",
      variant: 'error',
    });
    return null;
  });
  await loaded?.downloadFile(path);
}
