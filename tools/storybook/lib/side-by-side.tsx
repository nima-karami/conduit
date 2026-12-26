import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EVENT_ID } from 'storybook/actions';
import { STORY_FINISHED, UPDATE_GLOBALS, UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import type { Args } from 'storybook/internal/csf';
import { addons } from 'storybook/preview-api';
import { DEFAULT_THEME, THEMES } from '../../../packages/workspace/themes/registry';
import {
  COMPOSITION_LIST,
  COMPOSITION_OUTLINE,
  COMPOSITION_READY,
  COMPOSITION_REQUEST,
} from '../composition/events';
import type { StoryGlobals } from './globals';

const outward = new Set([
  EVENT_ID,
  STORY_FINISHED,
  COMPOSITION_LIST,
  COMPOSITION_READY,
  'storybook/a11y/result',
  'storybook/a11y/error',
  'storybook/a11y/running',
]);
const inward = [COMPOSITION_REQUEST, COMPOSITION_OUTLINE];
const a11yManual = 'storybook/a11y/manual';
const frameLimit = 20_000;
const comparisonThemes = [...THEMES].sort(
  (a, b) => Number(b.id === DEFAULT_THEME) - Number(a.id === DEFAULT_THEME),
);

export interface ComparisonViewport {
  width: number;
  height: number;
}

type ChildWindow = Window & { __STORYBOOK_ADDONS_CHANNEL__?: ReturnType<typeof addons.getChannel> };

function storybookEvent(data: unknown): string | undefined {
  if (typeof data !== 'string' || !data.includes('storybook-channel')) return;
  try {
    const payload = JSON.parse(data);
    if (payload.key === 'storybook-channel') return payload.event?.type;
  } catch {
    // Other addons can post plain strings to their parent window.
  }
}

function ThemeFrame({
  storyId,
  theme,
  label,
  index,
  args,
  globals,
  viewport,
  onReady,
  register,
}: {
  storyId: string;
  theme: (typeof THEMES)[number]['id'];
  label: string;
  index: number;
  args: Args;
  globals: StoryGlobals;
  viewport: ComparisonViewport;
  onReady(index: number): void;
  register(index: number, frame: HTMLIFrameElement | null): void;
}) {
  const [generation, reload] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready'>('loading');
  const [error, setError] = useState<string>();
  const frame = useRef<HTMLIFrameElement | null>(null);
  const slot = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(viewport.width);
  const initial = useRef(globals);
  const watcher = useRef<MutationObserver | undefined>(undefined);

  useLayoutEffect(() => {
    const current = slot.current;
    if (!current) return;
    const measure = () => setWidth(current.clientWidth);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (status === 'ready' || error) return;
    const timer = window.setTimeout(() => setError('The story did not become ready.'), frameLimit);
    return () => window.clearTimeout(timer);
  }, [status, error, generation]);
  useEffect(() => () => watcher.current?.disconnect(), []);

  useEffect(() => {
    if (status !== 'ready') return;
    const channel = (frame.current?.contentWindow as ChildWindow | undefined)
      ?.__STORYBOOK_ADDONS_CHANNEL__;
    // Keep each story's own action callbacks in its frame.
    const updatedArgs = Object.fromEntries(
      Object.entries(args).filter(([, value]) => typeof value !== 'function'),
    );
    channel?.receive?.({
      type: UPDATE_STORY_ARGS,
      from: 'conduit-comparison',
      args: [{ storyId, updatedArgs }],
    });
  }, [args, status, storyId]);

  useEffect(() => {
    if (status !== 'ready') return;
    const channel = (frame.current?.contentWindow as ChildWindow | undefined)
      ?.__STORYBOOK_ADDONS_CHANNEL__;
    channel?.receive?.({
      type: UPDATE_GLOBALS,
      from: 'conduit-comparison',
      args: [{ globals: { ...globals, theme } }],
    });
  }, [globals, status, theme]);

  function inspectDocument() {
    watcher.current?.disconnect();
    const root = frame.current?.contentDocument?.documentElement;
    if (!root) {
      setError('The story frame could not be opened.');
      return;
    }
    const update = () => {
      if (root.dataset.storyError !== undefined) {
        setError(root.dataset.storyError || 'The story reported an error.');
      } else if (root.dataset.storyReady === 'true') {
        setStatus('ready');
        onReady(index);
      }
    };
    watcher.current = new MutationObserver(update);
    watcher.current.observe(root, {
      attributes: true,
      attributeFilter: ['data-story-ready', 'data-story-error'],
    });
    update();
  }

  const query = new URLSearchParams({
    id: storyId,
    viewMode: 'story',
    globals: Object.entries({ ...initial.current, theme })
      .map(([key, value]) => `${key}:${value}`)
      .join(';'),
  });

  return (
    <>
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button
            className="btn"
            type="button"
            onClick={() => {
              watcher.current?.disconnect();
              setError(undefined);
              setStatus('loading');
              reload((value) => value + 1);
            }}
          >
            Reload
          </button>
        </div>
      )}
      {status === 'loading' && !error && <p role="status">Loading…</p>}
      <div
        ref={slot}
        style={{
          display: error ? 'none' : 'block',
          position: 'relative',
          aspectRatio: `${viewport.width} / ${viewport.height}`,
          overflow: 'hidden',
        }}
      >
        <iframe
          key={generation}
          title={label}
          src={`./iframe.html?${query}`}
          ref={(node) => {
            frame.current = node;
            register(index, node);
          }}
          onLoad={inspectDocument}
          onError={() => setError('The story frame could not be loaded.')}
          data-side-by-side-frame={theme}
          style={{
            position: 'absolute',
            inset: 0,
            width: viewport.width,
            height: viewport.height,
            border: 0,
            transformOrigin: 'top left',
            transform: `scale(${width / viewport.width})`,
          }}
        />
      </div>
    </>
  );
}

export function SideBySide({
  storyId,
  args,
  globals,
  viewport = { width: 1440, height: 900 },
}: {
  storyId: string;
  args: Args;
  globals: StoryGlobals;
  viewport?: ComparisonViewport;
}): ReactElement {
  const frames = useRef<(HTMLIFrameElement | null)[]>([]);
  const [started, setStarted] = useState(0);

  useLayoutEffect(() => {
    const intercept = (message: MessageEvent) => {
      if (message.origin !== location.origin) return;
      const event = storybookEvent(message.data);
      if (!event) return;
      if (event === a11yManual && message.source === window.parent) {
        message.stopImmediatePropagation();
        frames.current[0]?.contentWindow?.postMessage(message.data, location.origin);
        return;
      }
      const index = frames.current.findIndex(
        (frame) => frame && frame.contentWindow === message.source,
      );
      if (index < 0) return;
      // The comparison shell owns Storybook's lifecycle. Only the primary frame supplies addon data.
      message.stopImmediatePropagation();
      if (index === 0 && outward.has(event) && window.parent !== window) {
        window.parent.postMessage(message.data, location.origin);
      }
    };

    const channel = addons.getChannel();
    const handlers = inward.map((event) => {
      const send = (...args: unknown[]) => {
        const primary = frames.current[0]?.contentWindow as ChildWindow | undefined;
        primary?.__STORYBOOK_ADDONS_CHANNEL__?.receive?.({
          type: event,
          from: 'conduit-comparison',
          args,
        });
      };
      channel.on(event, send);
      return () => channel.off(event, send);
    });
    window.addEventListener('message', intercept, true);
    setStarted(1);
    return () => {
      window.removeEventListener('message', intercept, true);
      for (const dispose of handlers) dispose();
    };
  }, []);

  return (
    <main
      aria-label="Theme comparison"
      style={{
        position: 'fixed',
        inset: 0,
        display: 'grid',
        gridTemplateColumns: 'repeat(3, minmax(280px, 1fr))',
        gap: 12,
        padding: 12,
        overflow: 'auto',
      }}
    >
      {comparisonThemes.map(({ id, label }, index) => {
        const name = index === 0 ? `${label} · Primary` : label;
        return (
          <section
            key={id}
            aria-label={name}
            style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}
          >
            <h2 style={{ fontSize: 'inherit', margin: 0 }}>{name}</h2>
            {index < started && (
              <ThemeFrame
                storyId={storyId}
                theme={id}
                label={name}
                index={index}
                args={args}
                globals={globals}
                viewport={viewport}
                onReady={(ready) => setStarted((count) => Math.max(count, ready + 2))}
                register={(position, frame) => {
                  frames.current[position] = frame;
                }}
              />
            )}
          </section>
        );
      })}
    </main>
  );
}
