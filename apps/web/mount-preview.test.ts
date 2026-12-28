// @vitest-environment jsdom
import type { Channel } from '@conduit/protocol/network/channel';
import { expect, it, vi } from 'vitest';
import { mountPreview } from './preview';

it('restricts the frame and handoff to the expected source and origin, with a timeout', () => {
  vi.useFakeTimers();
  const events = new EventTarget();
  vi.stubGlobal('window', events);
  vi.stubGlobal('location', new URL('https://client.example.org'));
  const frame = document.createElement('iframe');
  Object.defineProperty(frame, 'sandbox', { value: { value: '' } });
  const send = vi.fn();
  const source = { postMessage: send };
  Object.defineProperty(frame, 'contentWindow', { value: source });
  const channel: Channel = {
    kind: 'preview',
    name: 'a',
    connectionId: '',
    send: vi.fn(),
    close: vi.fn(),
    onClose: vi.fn(),
    onMessage: vi.fn(),
  };
  const warn = vi.fn();
  const ready = (target: object, origin: string) =>
    events.dispatchEvent(
      Object.assign(new Event('message'), { source: target, origin, data: 'preview-ready' }),
    );
  try {
    const close = mountPreview(frame, 'preview.example.org', channel, '/app', undefined, warn);
    const origin = new URL(frame.src).origin;
    expect(frame.sandbox.value).toBe('allow-scripts allow-same-origin');
    ready({}, origin);
    ready(source, 'https://other.example.org');
    expect(send).not.toHaveBeenCalled();
    ready(source, origin);
    expect(send).toHaveBeenCalledWith({ path: '/app' }, origin, [expect.anything()]);
    vi.advanceTimersByTime(30000);
    expect(warn).not.toHaveBeenCalled();
    close();
    expect(channel.close).toHaveBeenCalledOnce();
    const { port1 } = new MessageChannel();
    const localhost = mountPreview(frame, 'preview.example.org', channel, '/app', () => port1);
    expect(frame.sandbox.value).toBe('allow-scripts allow-same-origin allow-forms');
    localhost();
    send.mockClear();
    const anchored = mountPreview(frame, 'preview.example.org', channel, '/app?q=1#part');
    ready(source, new URL(frame.src).origin);
    expect(send.mock.calls[0][0]).toEqual({ path: '/app?q=1#part' });
    anchored();
    expect(() => mountPreview(frame, 'preview.example.org', channel, '/../x#part')).toThrow();
    const cancel = mountPreview(frame, 'preview.example.org', channel, '/app', undefined, warn);
    vi.advanceTimersByTime(30000);
    expect(warn).toHaveBeenCalledOnce();
    cancel();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
