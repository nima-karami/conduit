import type { Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import { drawOnlyWhileShown } from './terminal-paused-draw';

const fake = () => {
  const draw = vi.fn();
  const service = {
    _isPaused: false,
    _needsFullRefresh: false,
    _renderer: { value: { renderRows: draw as (start: number, end: number) => void } },
    setRenderer(renderer: { renderRows: (start: number, end: number) => void }) {
      this._renderer.value = renderer;
    },
  };
  drawOnlyWhileShown({ _core: { _renderService: service } } as unknown as Terminal);
  return { draw, service };
};

describe('drawOnlyWhileShown', () => {
  it('draws rows while shown', () => {
    const { draw, service } = fake();
    service._renderer.value.renderRows(0, 23);
    expect(draw).toHaveBeenCalledWith(0, 23);
    expect(service._needsFullRefresh).toBe(false);
  });

  it('draws nothing while paused and asks for a full redraw on showing', () => {
    const { draw, service } = fake();
    service._isPaused = true;
    service._renderer.value.renderRows(0, 23);
    expect(draw).not.toHaveBeenCalled();
    expect(service._needsFullRefresh).toBe(true);
  });

  it('covers a renderer set later', () => {
    const { service } = fake();
    const next = vi.fn();
    service.setRenderer({ renderRows: next });
    service._isPaused = true;
    service._renderer.value.renderRows(0, 23);
    expect(next).not.toHaveBeenCalled();
  });

  it('leaves a terminal without the internals alone', () => {
    expect(() => drawOnlyWhileShown({} as Terminal)).not.toThrow();
  });
});
