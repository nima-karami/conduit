import {
  type FileContentDTO,
  MAX_CLIPBOARD_PNG_BYTES,
  MAX_CLIPBOARD_PNG_PIXELS,
} from '@conduit/workspace/protocol';
import { useEffect, useState } from 'react';
import { isHosted, post } from '../bridge';
import { ContextMenu, type MenuState } from '../components/context-menu';
import { clipboardPathText } from '../files/clipboard-paths';
import { canUseLocalFileManager, downloadFile } from '../files/download-file';
import { fileNameOf } from '../files/file-tree';
import { requestHost } from '../host-request';
import { drawnLoad, fileLoad } from '../load-times';
import { log } from '../log';
import { pushToast } from '../overlays/toast-store';
import { focusWithoutRing } from '../shell/dashboard-pointer-focus';
import { rendererPlatform } from '../workbench/platform-words';
import { type ImageCopyOutcome, imageCopyFeedback } from './image-copy-feedback';
import { type ImageMenuTrigger, ImageStage } from './image-stage';
import { buildImageViewerMenu } from './image-viewer-menu';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function reportImageCopy(outcome: ImageCopyOutcome, cause?: unknown): void {
  if (outcome !== 'copied') {
    log.warn('ipc', 'Image copy did not confirm success', {
      outcome,
      ...(cause === undefined ? {} : { error: cause }),
    });
  }
  pushToast(imageCopyFeedback(outcome));
}

async function copyImage(image: HTMLImageElement): Promise<void> {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (width * height > MAX_CLIPBOARD_PNG_PIXELS) {
    reportImageCopy('invalid', 'Decoded image exceeds the pixel limit');
    return;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No canvas context');
    ctx.drawImage(image, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) {
      reportImageCopy('encode-failed', 'Canvas toBlob returned null');
      return;
    }
    if (blob.size > MAX_CLIPBOARD_PNG_BYTES) {
      reportImageCopy('invalid', 'Encoded PNG exceeds the byte limit');
      return;
    }
    const png = new Uint8Array(await blob.arrayBuffer());
    const reply = await requestHost(
      (requestId) => ({ type: 'fs:copyImage', requestId, png }),
      ['fs:copyImageResult'],
      30_000,
    );
    reportImageCopy(reply?.outcome ?? 'no-reply');
  } catch (error) {
    reportImageCopy('failed', error);
  }
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    log.warn('ipc', 'Could not copy image reference', { error });
    pushToast({ message: 'Could not copy text to the clipboard.', variant: 'error' });
  }
}

export function ImageViewer({ doc, focusKey }: { doc: FileContentDTO; focusKey?: string }) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [menu, setMenu] = useState<{ state: MenuState; stage: HTMLDivElement; src: string } | null>(
    null,
  );

  const src = doc.image?.dataUrl;
  useEffect(() => {
    setMenu((open) => (open?.src === src ? open : null));
  }, [src]);

  if (!doc.image) {
    return <div className="viewer__notice">{doc.error ?? 'Image could not be loaded.'}</div>;
  }

  const { dataUrl, bytes } = doc.image;
  const name = fileNameOf(doc.path);
  const local = canUseLocalFileManager(doc.path);
  const caption = dims ? `${dims.w} × ${dims.h} px · ${formatBytes(bytes)}` : formatBytes(bytes);

  const openMenu = ({ image, stage, x, y, keyboard }: ImageMenuTrigger) => {
    setMenu({
      stage,
      src: dataUrl,
      state: {
        x,
        y,
        keyboard,
        items: buildImageViewerMenu(rendererPlatform, {
          copyImage: () => void copyImage(image),
          copyPath: () => void copyText(clipboardPathText(doc.path)),
          copyName: () => void copyText(name),
          reveal: local ? () => post({ type: 'revealInExplorer', path: doc.path }) : undefined,
          download: local ? undefined : () => void downloadFile(doc.path),
        }),
      },
    });
  };
  const activeMenu = menu?.src === dataUrl ? menu : null;

  return (
    <>
      <ImageStage
        src={dataUrl}
        label={name}
        caption={caption}
        className="image-viewer"
        onNatural={(natural) => {
          setDims(natural);
          drawnLoad(fileLoad(doc.path));
        }}
        onFailed={() => drawnLoad(fileLoad(doc.path), true)}
        focusKey={focusKey}
        onImageMenu={isHosted ? openMenu : undefined}
      />
      {activeMenu && (
        <ContextMenu
          menu={activeMenu.state}
          onClose={() => {
            setMenu(null);
            const focused = document.activeElement;
            if (
              document.hasFocus() &&
              (focused === document.body || focused?.closest('.ctxmenu'))
            ) {
              focusWithoutRing(activeMenu.stage, { preventScroll: true });
            }
          }}
        />
      )}
    </>
  );
}
