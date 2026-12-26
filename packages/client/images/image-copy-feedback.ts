import type { HostToWebview } from '@conduit/workspace/protocol';
import type { PushToastInput } from '../overlays/toast-store';

export type ImageCopyOutcome =
  | Extract<HostToWebview, { type: 'fs:copyImageResult' }>['outcome']
  | 'no-reply'
  | 'encode-failed';

const feedback: Record<ImageCopyOutcome, PushToastInput> = {
  copied: { message: 'Image copied', variant: 'info' },
  invalid: { message: 'Image is too large or unreadable to copy', variant: 'error' },
  failed: { message: 'Could not copy image to the clipboard.', variant: 'error' },
  'no-reply': { message: 'Image copy is taking longer than expected.', variant: 'info' },
  'encode-failed': { message: 'Could not prepare image for the clipboard.', variant: 'error' },
};

export function imageCopyFeedback(outcome: ImageCopyOutcome): PushToastInput {
  return feedback[outcome];
}
