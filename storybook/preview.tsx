import './host/install';
import './composition/commit-hook';
import '../webview/monaco-setup';
import '../webview/fonts';
import '../webview/styles.css';
import type { Preview } from '@storybook/react-vite';
import {
  FORCE_REMOUNT,
  STORY_ERRORED,
  STORY_THREW_EXCEPTION,
} from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';
import { loadBootFonts } from '../webview/terminal-fonts';
import { THEMES } from '../webview/themes';
import { onCompositionCommit } from './composition/commit-hook';
import {
  COMPOSITION_LIST,
  COMPOSITION_OUTLINE,
  COMPOSITION_READY,
  COMPOSITION_REQUEST,
  type CompositionSubscription,
} from './composition/events';
import { outlineComponent } from './composition/outline';
import { indexCompositionStories, readComposition } from './composition/read-composition';
import { DocsPage } from './docs/docs-page';
import { setStoryHost } from './host/story-host';
import { DEFAULT_GLOBALS, GLOBAL_CHOICES, parseGlobals, settingsFor } from './lib/globals';
import { markStoryError, markStoryReady, StoryFrame } from './lib/story-frame';

const channel = addons.getChannel();
channel.on(STORY_THREW_EXCEPTION, (error: Error) => markStoryError(error));
channel.on(STORY_ERRORED, ({ description }: { description: string }) =>
  markStoryError(description),
);

const viewport = (width: number, height: number) => ({
  name: `${width}×${height}`,
  styles: { width: `${width}px`, height: `${height}px` },
});

let shown: string | undefined;
let compositionReady = false;
let compositionFrame = 0;
let subscription: CompositionSubscription | undefined;
let previousList: string | undefined;
let storyIndex: Promise<void> | undefined;

function loadCompositionIndex() {
  storyIndex ??= fetch('./index.json')
    .then((response) => {
      if (!response.ok) throw new Error(`Story index returned ${response.status}`);
      return response.json();
    })
    .then(({ entries }) => indexCompositionStories(entries))
    .catch((error) => console.error(error));
  return storyIndex;
}

async function publishComposition() {
  if (!compositionReady || !subscription || subscription.storyId !== shown) return;
  await loadCompositionIndex();
  if (!compositionReady || !subscription || subscription.storyId !== shown) return;
  const items = readComposition();
  const serialized = JSON.stringify(items);
  if (serialized === previousList) return;
  previousList = serialized;
  channel.emit(COMPOSITION_LIST, { storyId: shown, items });
}

function scheduleComposition() {
  if (!subscription || !compositionReady || compositionFrame) return;
  compositionFrame = requestAnimationFrame(() => {
    compositionFrame = 0;
    void publishComposition();
  });
}

onCompositionCommit(scheduleComposition);
channel.on(COMPOSITION_REQUEST, (request: CompositionSubscription) => {
  if (request.storyId !== shown) return;
  if (!request.active || !subscription) previousList = undefined;
  subscription = request.active ? request : undefined;
  outlineComponent(subscription?.id ?? null);
  scheduleComposition();
});
channel.on(COMPOSITION_OUTLINE, ({ id, storyId }: { id: string | null; storyId: string }) => {
  if (subscription && storyId === shown) outlineComponent(id);
});
channel.on(FORCE_REMOUNT, ({ storyId }: { storyId: string }) => {
  if (shown === storyId) location.reload();
});

const preview: Preview = {
  tags: ['autodocs'],
  initialGlobals: { ...DEFAULT_GLOBALS, viewport: { value: 'full', isRotated: false } },
  globalTypes: {
    theme: {
      name: 'Theme',
      toolbar: {
        dynamicTitle: true,
        items: [
          ...THEMES.map(({ id, label }) => ({ value: id, title: label })),
          { value: 'all', title: 'All three side by side' },
        ],
      },
    },
    density: {
      name: 'Density',
      toolbar: {
        dynamicTitle: true,
        items: GLOBAL_CHOICES.density.map((value) => ({ value, title: `Density ${value}` })),
      },
    },
    fontSize: {
      name: 'Text size',
      toolbar: {
        dynamicTitle: true,
        items: [
          { value: 'small', title: 'Text size 0.9' },
          { value: 'medium', title: 'Text size 1' },
          { value: 'large', title: 'Text size 1.12' },
          { value: 'xlarge', title: 'Text size 1.25' },
        ],
      },
    },
    background: {
      name: 'Background',
      toolbar: {
        dynamicTitle: true,
        items: GLOBAL_CHOICES.background.map((value) => ({ value, title: `Background ${value}` })),
      },
    },
    reduceMotion: {
      name: 'Reduce motion',
      toolbar: {
        dynamicTitle: true,
        items: GLOBAL_CHOICES.reduceMotion.map((value) => ({
          value,
          title: `Reduce motion ${value}`,
        })),
      },
    },
  },
  parameters: {
    docs: { story: { inline: false }, page: DocsPage },
    viewport: {
      options: {
        full: viewport(1440, 900),
        compact: viewport(1100, 720),
        minimum: viewport(900, 560),
      },
    },
  },
  async beforeEach({ id, parameters, globals }) {
    if (shown && shown !== id) {
      location.reload();
      await new Promise<never>(() => {});
    }
    shown = id;
    compositionReady = false;
    setStoryHost(parameters.host ?? {});
    delete document.documentElement.dataset.storyReady;
    delete document.documentElement.dataset.storyError;
    // Match webview/index.tsx so xterm measures the selected fonts at construction.
    await loadBootFonts(settingsFor(parseGlobals(globals)));
  },
  async afterEach({ abortSignal }) {
    try {
      await markStoryReady(abortSignal);
      if (!abortSignal.aborted && document.documentElement.dataset.storyReady === 'true') {
        compositionReady = true;
        channel.emit(COMPOSITION_READY, shown);
        scheduleComposition();
      }
    } catch (error) {
      markStoryError(error);
      throw error;
    }
  },
  decorators: [
    (Story, { globals }) => (
      <StoryFrame globals={parseGlobals(globals)}>
        <Story />
      </StoryFrame>
    ),
  ],
};

export default preview;
