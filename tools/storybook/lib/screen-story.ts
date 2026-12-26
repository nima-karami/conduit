import type { StoryObj } from '@storybook/react-vite';
import type { App } from '../../../packages/client/app';
import type { ScreenStateId } from '../checks/screen-states.mjs';
import type { StoryHostSpec } from '../host/story-host';
import { markStoryError } from './story-frame';

export type ScreenStep = (page: HTMLElement) => Promise<void>;
export interface ScreenSpec {
  host: StoryHostSpec;
  open?: readonly ScreenStep[];
  settled: string;
  /** Only for a state the product reaches through its own timer: that timer plus margin, never a guess. */
  settleMs?: number;
}

function waitForScreen(
  page: HTMLElement,
  selector: string,
  id: ScreenStateId,
  signal: AbortSignal,
  settleMs: number,
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    if (page.querySelector(selector)) {
      resolve();
      return;
    }
    const finish = () => {
      observer.disconnect();
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
    };
    const abort = () => {
      finish();
      reject(signal.reason);
    };
    const observer = new MutationObserver(() => {
      if (page.querySelector(selector)) {
        finish();
        resolve();
      }
    });
    const timeout = setTimeout(() => {
      finish();
      reject(new Error(`screen ${id} never showed ${selector}`));
    }, settleMs);
    signal.addEventListener('abort', abort, { once: true });
    observer.observe(page, { childList: true, subtree: true, attributes: true });
  });
}

export function screenStory(id: ScreenStateId, spec: ScreenSpec): StoryObj<typeof App> {
  return {
    parameters: { host: spec.host },
    async play({ canvasElement, abortSignal }) {
      const page = canvasElement.ownerDocument.body;
      try {
        for (const step of spec.open ?? []) {
          abortSignal.throwIfAborted();
          await step(page);
        }
        await waitForScreen(page, spec.settled, id, abortSignal, spec.settleMs ?? 10_000);
      } catch (error) {
        if (!abortSignal.aborted) markStoryError(error);
        throw error;
      }
    },
  };
}
