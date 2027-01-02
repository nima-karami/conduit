// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pushToast = vi.hoisted(() => vi.fn());
vi.mock('../overlays/toast-store', () => ({ pushToast }));

import { useSavedField } from './rows';

let root: Root;
let host: HTMLDivElement;
const save = vi.fn<(next: string) => boolean | Promise<boolean>>();

function Field({ numeric = false }: { numeric?: boolean }) {
  const validate = numeric
    ? (next: string) => /^\d+$/.test(next) && +next >= 8 && +next <= 32
    : undefined;
  return (
    <input
      {...useSavedField({
        value: numeric ? '14' : 'Harbour',
        save,
        failed: 'Not renamed',
        validate,
      })}
    />
  );
}

const input = () => host.querySelector('input') as HTMLInputElement;
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (key: string) =>
  act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
const leave = () =>
  act(async () => {
    input().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  save.mockReset().mockReturnValue(true);
  pushToast.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Field />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('a saved field', () => {
  it('saves once when Enter is pressed and the field is then left', async () => {
    let done: (saved: boolean) => void = () => {};
    save.mockReturnValue(new Promise((resolve) => (done = resolve)));
    await type('Pier');
    await press('Enter');
    await leave();
    await act(async () => done(true));
    expect(save.mock.calls).toEqual([['Pier']]);
    expect(pushToast).not.toHaveBeenCalled();
  });

  it('saves when it is left', async () => {
    await type(' Pier ');
    await leave();
    expect(save).toHaveBeenCalledWith('Pier');
  });

  it('puts the old value back on Escape and keeps the key from leaving Settings', async () => {
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    expect(input().hasAttribute('data-field-escape')).toBe(false);
    await type('Pier');
    expect(input().getAttribute('data-field-escape')).toBe('true');
    await press('Escape');
    expect(input().hasAttribute('data-field-escape')).toBe(false);
    expect(input().value).toBe('Harbour');
    expect(outside).not.toHaveBeenCalled();
    await press('Escape');
    expect(outside).toHaveBeenCalledOnce();
    document.body.removeEventListener('keydown', outside);
    await leave();
    expect(save).not.toHaveBeenCalled();
  });

  it('puts the old value back and says so when saving fails', async () => {
    save.mockResolvedValue(false);
    await type('Pier');
    await press('Enter');
    expect(input().value).toBe('Harbour');
    expect(pushToast).toHaveBeenCalledWith({ message: 'Not renamed', variant: 'error' });
  });

  it('saves nothing when nothing changed', async () => {
    await type('Harbour');
    await leave();
    expect(save).not.toHaveBeenCalled();
  });
});

describe('a saved field with validation', () => {
  beforeEach(async () => {
    await act(async () => root.render(<Field numeric />));
  });

  it('keeps a refused draft through blur, and Escape restores the saved value', async () => {
    await type('70');
    await press('Enter');
    await leave();
    expect(input().value).toBe('70');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(save).not.toHaveBeenCalled();
    expect(pushToast).not.toHaveBeenCalled();
    await press('Escape');
    expect(input().value).toBe('14');
    expect(input().hasAttribute('aria-invalid')).toBe(false);
  });

  it('clears the error on a valid edit and saves the corrected value', async () => {
    await type('4');
    await leave();
    expect(input().getAttribute('aria-invalid')).toBe('true');
    await type('32');
    expect(input().hasAttribute('aria-invalid')).toBe(false);
    await press('Enter');
    expect(save).toHaveBeenCalledExactlyOnceWith('32');
  });
});
