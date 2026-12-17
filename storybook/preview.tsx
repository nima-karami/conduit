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
import { COMPOSITION_LIST, COMPOSITION_OUTLINE, COMPOSITION_REQUEST } from './composition/events';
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
const storyIndex = fetch('./index.json')
  .then((response) => {
    if (!response.ok) throw new Error(`Story index returned ${response.status}`);
    return response.json();
  })
  .then(({ entries }) => indexCompositionStories(entries))
  .catch((error) => console.error(error));

function publishComposition() {
  compositionFrame = 0;
  if (shown && compositionReady) {
    channel.emit(COMPOSITION_LIST, { storyId: shown, items: readComposition() });
  }
}

onCompositionCommit(() => {
  if (compositionReady && !compositionFrame) {
    compositionFrame = requestAnimationFrame(publishComposition);
  }
});
channel.on(COMPOSITION_REQUEST, (storyId: string) => {
  if (storyId === shown) publishComposition();
});
channel.on(COMPOSITION_OUTLINE, ({ id, storyId }: { id: string | null; storyId: string }) => {
  if (storyId === shown) outlineComponent(id);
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
      toolbar: { dynamicTitle: true, items: [...GLOBAL_CHOICES.density] },
    },
    fontSize: {
      name: 'Text size',
      toolbar: {
        dynamicTitle: true,
        items: [
          { value: 'small', title: '0.9' },
          { value: 'medium', title: '1' },
          { value: 'large', title: '1.12' },
          { value: 'xlarge', title: '1.25' },
        ],
      },
    },
    background: {
      name: 'Background',
      toolbar: { dynamicTitle: true, items: [...GLOBAL_CHOICES.background] },
    },
    reduceMotion: {
      name: 'Reduce motion',
      toolbar: { dynamicTitle: true, items: [...GLOBAL_CHOICES.reduceMotion] },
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
    outlineComponent(null);
    setStoryHost(parameters.host ?? {});
    delete document.documentElement.dataset.storyReady;
    delete document.documentElement.dataset.storyError;
    // Match webview/index.tsx so xterm measures the selected fonts at construction.
    await loadBootFonts(settingsFor(parseGlobals(globals)));
  },
  async afterEach({ abortSignal }) {
    try {
      await markStoryReady(abortSignal);
      await storyIndex;
      if (!abortSignal.aborted && document.documentElement.dataset.storyReady === 'true') {
        compositionReady = true;
        publishComposition();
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
