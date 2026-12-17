import './host/install';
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
    setStoryHost(parameters.host ?? {});
    delete document.documentElement.dataset.storyReady;
    delete document.documentElement.dataset.storyError;
    // Match webview/index.tsx so xterm measures the selected fonts at construction.
    await loadBootFonts(settingsFor(parseGlobals(globals)));
  },
  async afterEach({ abortSignal }) {
    try {
      await markStoryReady(abortSignal);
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
