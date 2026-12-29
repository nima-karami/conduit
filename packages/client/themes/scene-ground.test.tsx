// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SceneGround } from './scene-ground';

const { mountScene, update, dispose } = vi.hoisted(() => {
  const update = vi.fn();
  const dispose = vi.fn();
  return { update, dispose, mountScene: vi.fn(() => ({ update, dispose })) };
});
vi.mock('./scene-host', () => ({ mountScene }));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => act(async () => root.unmount()));

const render = (themeId: string, options = {}) =>
  act(async () => root.render(<SceneGround themeId={themeId} options={options} />));

it('is nothing for a theme without a scene', async () => {
  await render('not-a-theme');
  expect(host.innerHTML).toBe('');
  expect(mountScene).not.toHaveBeenCalled();
});

it('sits behind everything, out of reach of pointer and assistive technology', async () => {
  await render('liquid-night', { background: 'mist', colour: 'pine' });
  await vi.waitFor(() => expect(mountScene).toHaveBeenCalledOnce());
  const ground = host.firstElementChild as HTMLElement;
  expect(ground.getAttribute('aria-hidden')).toBe('true');
  expect(ground.style.pointerEvents).toBe('none');
  expect(ground.style.position).toBe('fixed');
  expect(ground.style.zIndex).toBe('-1');
  expect(ground.dataset.still).toBe('mist-pine');
  expect(mountScene).toHaveBeenCalledWith(ground, 'liquid-night', {
    options: { background: 'mist', colour: 'pine' },
  });
});

it('updates the running scene, and disposes it on the switch away', async () => {
  await render('liquid-night');
  await vi.waitFor(() => expect(mountScene).toHaveBeenCalledOnce());
  await render('liquid-night', { colour: 'ember' });
  expect(update).toHaveBeenLastCalledWith({ options: { colour: 'ember' } });
  expect(mountScene).toHaveBeenCalledOnce();
  expect(dispose).not.toHaveBeenCalled();
  await render('not-a-theme');
  expect(dispose).toHaveBeenCalledOnce();
  expect(host.innerHTML).toBe('');
});
