import type { Terminal } from '@xterm/xterm';

interface Renderer {
  renderRows(start: number, end: number): void;
}

interface RenderService {
  _isPaused: boolean;
  _needsFullRefresh: boolean;
  _renderer: { value?: Renderer };
  setRenderer(renderer: Renderer | undefined): void;
}

/**
 * xterm 6 pauses a terminal that is off screen, but every scroll refreshes the selection, and that
 * refresh (like a deferred resize) reaches the renderer directly, which draws every row. In a
 * `display: none` host the DOM renderer cannot cache a glyph width, so each cell then costs a
 * layout and output into a few hidden terminals stalls the window. A paused renderer draws no
 * rows; xterm redraws them all when the terminal is shown. Call after `term.open`.
 */
export function drawOnlyWhileShown(term: Terminal): void {
  const service = (term as unknown as { _core?: { _renderService?: RenderService } })._core
    ?._renderService;
  if (!service) return;
  const gate = (renderer: Renderer | undefined) => {
    if (!renderer) return;
    const draw = renderer.renderRows.bind(renderer);
    renderer.renderRows = (start, end) => {
      if (service._isPaused) service._needsFullRefresh = true;
      else draw(start, end);
    };
  };
  gate(service._renderer.value);
  // The WebGL addon swaps the renderer in and out.
  const setRenderer = service.setRenderer.bind(service);
  service.setRenderer = (renderer) => {
    gate(renderer);
    setRenderer(renderer);
  };
}
