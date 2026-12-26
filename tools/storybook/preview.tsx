import './host/install';
import './composition/commit-hook';
import '../../packages/client/monaco/monaco-setup';
import '../../packages/client/appearance/fonts';
import '../../packages/client/styles.css';
import type { Preview } from '@storybook/react-vite';
import {
  FORCE_REMOUNT,
  STORY_ERRORED,
  STORY_THREW_EXCEPTION,
} from 'storybook/internal/core-events';
import type { Renderer } from 'storybook/internal/csf';
import { addons, type PreviewWeb } from 'storybook/preview-api';
import { configure } from 'storybook/test';
import { loadBootFonts } from '../../packages/client/terminal/terminal-fonts';
import { THEMES } from '../../packages/workspace/themes/registry';
import { onCompositionCommit } from './composition/commit-hook';
import {
  COMPOSITION_LIST,
  COMPOSITION_OUTLINE,
  COMPOSITION_READY,
  COMPOSITION_REQUEST,
  type CompositionSubscription,
} from './composition/events';
import { outlineComponent } from './composition/outline';
import {
  indexCompositionStories,
  readComposition,
  readRenderedComponentIds,
} from './composition/read-composition';
import { createCompositionSubscription } from './composition/subscription';
import { DocsPage } from './docs/docs-page';
import { setStoryHost } from './host/story-host';
import { DEFAULT_GLOBALS, GLOBAL_CHOICES, parseGlobals, settingsFor } from './lib/globals';
import { SideBySide } from './lib/side-by-side';
import { markStoryError, markStoryReady, StoryFrame } from './lib/story-frame';

Object.defineProperty(globalThis, '__conduitRenderedComponentIds', {
  configurable: true,
  value: readRenderedComponentIds,
});

// Parts of the app load when first shown, which takes seconds on a busy machine.
configure({ asyncUtilTimeout: 10_000 });

const channel = addons.getChannel();
channel.on(STORY_THREW_EXCEPTION, (error: Error) => markStoryError(error));
channel.on(STORY_ERRORED, ({ description }: { description: string }) =>
  markStoryError(description),
);

const viewport = (width: number, height: number) => ({
  name: `${width}×${height}`,
  styles: { width: `${width}px`, height: `${height}px` },
});

const windowSizes = {
  full: { width: 1440, height: 900 },
  compact: { width: 1100, height: 720 },
  minimum: { width: 900, height: 560 },
};

let shown: string | undefined;
let comparing = false;
let compositionReady = false;
let compositionFrame = 0;
const subscription = createCompositionSubscription();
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
  if (comparing || !compositionReady || !subscription.isActive(shown)) return;
  await loadCompositionIndex();
  if (comparing || !compositionReady || !subscription.isActive(shown)) return;
  const items = readComposition();
  if (!subscription.changed(shown, items)) return;
  channel.emit(COMPOSITION_LIST, { storyId: shown, items });
}

function scheduleComposition() {
  if (comparing || !subscription.isActive(shown) || !compositionReady || compositionFrame) return;
  compositionFrame = requestAnimationFrame(() => {
    compositionFrame = 0;
    void publishComposition();
  });
}

onCompositionCommit(scheduleComposition);
channel.on(COMPOSITION_REQUEST, (request: CompositionSubscription) => {
  if (comparing || request.storyId !== shown) return;
  subscription.update(shown, request);
  outlineComponent(subscription.outline(shown));
  scheduleComposition();
});
channel.on(COMPOSITION_OUTLINE, ({ id, storyId }: { id: string | null; storyId: string }) => {
  if (!comparing && subscription.isActive(shown) && storyId === shown) outlineComponent(id);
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
          { value: 'all', title: 'All themes side by side' },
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
        ...Object.fromEntries(
          Object.entries(windowSizes).map(([name, size]) => [
            name,
            viewport(size.width, size.height),
          ]),
        ),
        networkPhone: viewport(390, 844),
      },
    },
  },
  async beforeEach({ id, parameters, globals, mount }) {
    if (shown && shown !== id) {
      location.reload();
      await new Promise<never>(() => {});
    }
    shown = id;
    comparing = globals.theme === 'all';
    if (comparing) {
      // The primary frame owns accessibility results while the comparison shell is mounted.
      globals.a11y = { manual: true };
    }
    compositionReady = false;
    setStoryHost(parameters.host ?? {});
    delete document.documentElement.dataset.storyReady;
    delete document.documentElement.dataset.storyError;
    // Match packages/client/index.tsx so xterm measures the selected fonts at construction.
    await loadBootFonts(settingsFor(parseGlobals(globals)));
    if (!comparing) return;

    const runtime = (
      globalThis as typeof globalThis & { __STORYBOOK_PREVIEW__?: PreviewWeb<Renderer> }
    ).__STORYBOOK_PREVIEW__;
    const render = runtime?.storyRenders.find((entry) => entry.id === id);
    if (!render) throw new Error(`Storybook could not prepare the comparison for ${id}`);
    if (render.story?.usesMount) await mount();
    // Only the child canvases contain the elements that the story's play steps operate on.
    const { autoplay } = render.renderOptions;
    render.renderOptions.autoplay = false;
    return () => {
      render.renderOptions.autoplay = autoplay;
    };
  },
  async afterEach({ abortSignal }) {
    try {
      await markStoryReady(abortSignal);
      if (
        !comparing &&
        !abortSignal.aborted &&
        document.documentElement.dataset.storyReady === 'true'
      ) {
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
    (Story, { id, args, globals }) => {
      const settings = parseGlobals(globals);
      comparing = settings.theme === 'all';
      const selected =
        Object.entries(windowSizes).find(([name]) => name === globals.viewport?.value)?.[1] ??
        windowSizes.full;
      const comparisonViewport = globals.viewport?.isRotated
        ? { width: selected.height, height: selected.width }
        : selected;
      return (
        <StoryFrame globals={settings}>
          {comparing ? (
            <SideBySide
              key={id}
              storyId={id}
              args={args}
              globals={settings}
              viewport={comparisonViewport}
            />
          ) : (
            <Story />
          )}
        </StoryFrame>
      );
    },
  ],
};

export default preview;
