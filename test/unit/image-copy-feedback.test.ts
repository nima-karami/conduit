import { describe, expect, it } from 'vitest';
import { imageCopyFeedback } from '../../webview/image-copy-feedback';

describe('image copy feedback', () => {
  it.each([
    ['copied', 'info', 'Image copied'],
    ['invalid', 'error', 'Image is too large or unreadable to copy'],
    ['failed', 'error', 'Could not copy image to the clipboard.'],
    ['no-reply', 'info', 'Image copy is taking longer than expected.'],
    ['encode-failed', 'error', 'Could not prepare image for the clipboard.'],
  ] as const)('reports %s as %s', (outcome, variant, message) => {
    expect(imageCopyFeedback(outcome)).toEqual({ variant, message });
  });
});
