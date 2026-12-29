// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasEverything, loadEverything, onDemand, useOnDemand } from './on-demand';
import { drawWith, onDemandDialog, onDemandView, onDemandViews } from './on-demand-view';
import { getOverlays } from './overlays/overlay-store';
import { useFocusTrap } from './overlays/use-focus-trap';
import { useOverlayEntry } from './overlays/use-overlay-entry';

const { startOver } = vi.hoisted(() => ({ startOver: vi.fn(async () => {}) }));
vi.mock('./host/start-over', () => ({ startOver }));
vi.mock('./log', () => ({ log: { error: vi.fn() } }));
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => act(async () => root.unmount()));

const Hello = ({ name }: { name: string }) => <p>hello {name}</p>;

it('downloads a part once, however many ask', async () => {
  const fetch = vi.fn(async () => 'here');
  const part = onDemand(fetch);
  expect(part.now()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(await Promise.all([part.load(), part.load()])).toEqual(['here', 'here']);
  expect(part.now()).toBe('here');
  expect(fetch).toHaveBeenCalledOnce();
});

it('asks for a part only when it is wanted', async () => {
  const fetch = vi.fn(async () => 'here');
  const part = onDemand(fetch);
  const Probe = ({ wanted }: { wanted: boolean }) => <i>{useOnDemand(part, wanted) ?? 'none'}</i>;
  await act(async () => root.render(<Probe wanted={false} />));
  expect(fetch).not.toHaveBeenCalled();
  expect(host.textContent).toBe('none');
  await act(async () => root.render(<Probe wanted />));
  expect(host.textContent).toBe('here');
});

it('draws a view when its code arrives', async () => {
  let arrive = (_: typeof Hello) => {};
  const View = onDemandView(() => new Promise<typeof Hello>((done) => (arrive = done)));
  await act(async () => root.render(<View name="Ann" />));
  expect(host.textContent).toBe('');
  await act(async () => arrive(Hello));
  expect(host.textContent).toBe('hello Ann');
});

it('holds the place of a view until its code arrives', async () => {
  let arrive = (_: typeof Hello) => {};
  const View = onDemandView(
    () => new Promise<typeof Hello>((done) => (arrive = done)),
    ({ name }) => <p>wait for {name}</p>,
  );
  await act(async () => root.render(<View name="Ann" />));
  expect(host.textContent).toBe('wait for Ann');
  await act(async () => arrive(Hello));
  expect(host.textContent).toBe('hello Ann');
});

it('draws a loaded view in the same paint, and keeps its state', async () => {
  const Counter = ({ step }: { step: number }) => {
    const [first] = useState(step);
    return (
      <p>
        {first}/{step}
      </p>
    );
  };
  const View = onDemandView(async () => Counter);
  await loadEverything();
  expect(hasEverything()).toBe(true);
  // Without awaiting: nothing may be left for a later paint.
  act(() => root.render(<View step={1} />));
  expect(host.textContent).toBe('1/1');
  act(() => root.render(<View step={2} />));
  expect(host.textContent).toBe('1/2');
});

it('says when the code cannot be downloaded, and tries again on request', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let online = false;
  const View = onDemandView(async () => {
    if (!online) throw new TypeError('Failed to fetch');
    return Hello;
  });
  await act(async () => root.render(<View name="Ann" />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("couldn't be loaded");
  online = true;
  await act(async () => host.querySelector('button')?.click());
  expect(host.textContent).toBe('hello Ann');
});

it("leaves the view's own errors to the boundary around it", async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const Broken = () => {
    throw new Error('its own');
  };
  const View = onDemandView(async () => Broken);
  await expect(act(async () => root.render(<View />))).rejects.toThrow('its own');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('waits for the styles a view is drawn with', async () => {
  let styled = () => {};
  drawWith(() => new Promise((done) => (styled = done)));
  const View = onDemandView(async () => Hello);
  await act(async () => root.render(<View name="Ann" />));
  expect(host.textContent).toBe('');
  await act(async () => styled());
  expect(host.textContent).toBe('hello Ann');
  drawWith(async () => {});
});

it('draws views of one download together, also one that lies inside another', async () => {
  const fetch = vi.fn(async () => ({
    Pane: ({ children }: { children: ReactNode }) => <div>pane {children}</div>,
    Hello,
  }));
  const view = onDemandViews(fetch);
  const Pane = view((code) => code.Pane);
  const Bar = view((code) => code.Hello);
  const seen = new Set<string>();
  const Watch = () => {
    useLayoutEffect(() => void seen.add(host.textContent ?? ''));
    return null;
  };
  await act(async () =>
    root.render(
      <Pane>
        <Bar name="bar" />
        <Watch />
      </Pane>,
    ),
  );
  expect([...seen]).toEqual(['pane hello bar']);
  expect(fetch).toHaveBeenCalledOnce();
});

describe('a dialog', () => {
  interface DialogProps {
    onClose(): void;
  }
  function Search({ onClose }: DialogProps) {
    const ref = useRef<HTMLDivElement>(null);
    const field = useRef<HTMLInputElement>(null);
    const { restoreFocus } = useFocusTrap(ref);
    useOverlayEntry('modal', () => {
      restoreFocus();
      onClose();
    });
    useEffect(() => field.current?.focus(), []);
    return (
      <div ref={ref}>
        <input ref={field} aria-label="Search" />
      </div>
    );
  }
  let editor: HTMLTextAreaElement;
  const typed = vi.fn();
  const onClose = vi.fn();
  const press = (key: string) =>
    act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  const button = (name: string) => {
    const found = [...document.querySelectorAll('button')].find((one) => one.textContent === name);
    if (!found) throw new Error(`no button ${name}`);
    return found;
  };
  /** Opened from the editor, and gone once it is closed. */
  async function open(fetch: () => Promise<typeof Search>) {
    const Dialog = onDemandDialog(fetch);
    const Opened = () => {
      const [shown, setShown] = useState(true);
      return shown ? (
        <Dialog
          onClose={() => {
            onClose();
            setShown(false);
          }}
        />
      ) : null;
    };
    await act(async () => root.render(<Opened />));
  }
  beforeEach(() => {
    editor = document.createElement('textarea');
    editor.addEventListener('keydown', typed);
    document.body.append(host, editor);
    editor.focus();
  });
  afterEach(() => {
    editor.remove();
    host.remove();
    vi.clearAllMocks();
  });
  const never = () => new Promise<typeof Search>(() => {});

  it('has the keyboard from the first moment', async () => {
    await open(never);
    expect(getOverlays().map(({ kind }) => kind)).toEqual(['modal']);
    expect(document.activeElement).not.toBe(editor);
    expect(document.activeElement).not.toBe(document.body);
    await press('f');
    await press('Enter');
    await press('Tab');
    expect(typed).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-busy')).toBe('true');
  });

  it('is closed with Escape while it loads, and doesn’t come later', async () => {
    let arrive = (_: typeof Search) => {};
    await open(() => new Promise((done) => (arrive = done)));
    await press('Escape');
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(editor);
    await act(async () => arrive(Search));
    expect(document.querySelector('input')).toBeNull();
    expect(getOverlays()).toEqual([]);
    expect(document.activeElement).toBe(editor);
  });

  it('returns the focus to where it was before it loaded', async () => {
    let arrive = (_: typeof Search) => {};
    await open(() => new Promise((done) => (arrive = done)));
    await act(async () => arrive(Search));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Search');
    expect(getOverlays()).toHaveLength(1);
    await press('Escape');
    expect(document.activeElement).toBe(editor);
  });

  it('never leaves the keyboard with the editor while it is drawn', async () => {
    let arrive = (_: typeof Search) => {};
    let hadFocus: Element | null = null;
    await open(() => new Promise((done) => (arrive = done)));
    await act(async () => {
      arrive(Search);
      // The first moment a key could come: after the promise's own callbacks.
      const { port1, port2 } = new MessageChannel();
      await new Promise((done) => {
        port1.onmessage = done;
        port2.postMessage(null);
      });
      hadFocus = document.activeElement;
      port1.close();
    });
    expect((hadFocus as Element | null)?.getAttribute('aria-label')).toBe('Search');
  });

  it.each([
    ['Close', () => act(async () => button('Close').click())],
    ['Escape', () => press('Escape')],
  ])('can be closed with %s when it cannot be downloaded', async (_, close) => {
    await open(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("couldn't be loaded");
    await press('f');
    expect(typed).not.toHaveBeenCalled();
    await close();
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(editor);
  });

  it('tries again on request, with a new page if the browser has given the file up', async () => {
    let online = false;
    await open(async () => {
      if (!online) throw new TypeError('Failed to fetch');
      return Search;
    });
    expect(startOver).not.toHaveBeenCalled();
    online = true;
    await act(async () => button('Try again').click());
    expect(startOver).toHaveBeenCalledOnce();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Search');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('is there at once when its code is', async () => {
    const Dialog = onDemandDialog(async () => Search);
    await act(async () => root.render(<Dialog onClose={onClose} />));
    await act(async () => root.render(null));
    editor.focus();
    // Without awaiting: nothing may be left for a later paint.
    act(() => root.render(<Dialog onClose={onClose} />));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Search');
  });

  describe('with a question opened over it while it loads', () => {
    const answered = vi.fn();
    function Question() {
      const ref = useRef<HTMLDivElement>(null);
      useOverlayEntry('modal', answered);
      useEffect(() => ref.current?.focus(), []);
      return <div ref={ref} role="alertdialog" tabIndex={-1} />;
    }
    let asked: Root;
    const question = () => document.querySelector('[role="alertdialog"]');
    async function ask(fetch: () => Promise<typeof Search>) {
      await open(fetch);
      const place = document.createElement('div');
      document.body.append(place);
      asked = createRoot(place);
      await act(async () => asked.render(<Question />));
      expect(document.activeElement).toBe(question());
    }
    afterEach(async () => {
      await act(async () => asked.unmount());
    });

    it('stays below it, and leaves it the focus and Escape', async () => {
      let arrive = (_: typeof Search) => {};
      await ask(() => new Promise((done) => (arrive = done)));
      const [, above] = getOverlays();
      await act(async () => arrive(Search));
      expect(document.querySelector('input')).not.toBeNull();
      expect(getOverlays()).toHaveLength(2);
      expect(getOverlays()[1]).toBe(above);
      expect(document.activeElement).toBe(question());
      await press('Escape');
      expect(answered).toHaveBeenCalledOnce();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('has the keyboard once the question is gone', async () => {
      let arrive = (_: typeof Search) => {};
      await ask(() => new Promise((done) => (arrive = done)));
      await act(async () => arrive(Search));
      await act(async () => asked.render(null));
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Search');
      await press('Escape');
      expect(onClose).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(editor);
    });
  });
});

it('Desktop has all its code before it first draws, so nothing comes late', () => {
  const start = readFileSync(join(__dirname, 'index.tsx'), 'utf8');
  expect(start.match(/root\.render\(/g)).toHaveLength(1);
  expect(start).toMatch(
    /Promise\.all\(\[[^\]]*loadEverything\(\)[^\]]*\]\)\.then\(\(\) =>\s*root\.render\(/,
  );
});
