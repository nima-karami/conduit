import { editorComboFromEvent } from '../editor/editor-combo';
import { effectiveCombo, isMac, type KeyEvt, SHORTCUT_ACTIONS } from '../shortcuts';

// Per-surface font zoom (terminal + editor). The interface font-size setting
// (--font-scale) scales UI chrome; this is the separate Ctrl/Cmd +/-/0 zoom of the
// terminal (xterm) and code editor (Monaco) CONTENT, sized in JS rather than CSS.

export const MIN_SURFACE_FONT = 8;
export const MAX_SURFACE_FONT = 32;
export const DEFAULT_SURFACE_FONT = 13;

/** Clamp a surface font size to the supported range and round to an integer. */
export const clampSurfaceFont = (n: number): number =>
  Math.min(MAX_SURFACE_FONT, Math.max(MIN_SURFACE_FONT, Math.round(n)));

export function fontZoomTarget(
  current: number,
  event: KeyEvt,
  shortcuts: Record<string, string>,
): number | null {
  const key = event.key === '+' ? '=' : event.key === '_' ? '-' : event.key;
  const chord = editorComboFromEvent(
    {
      key,
      keyCode: event.keyCode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    },
    isMac,
  );
  const matches = (id: string, alias?: string) => {
    const action = SHORTCUT_ACTIONS.find((candidate) => candidate.id === id);
    return (
      action !== undefined &&
      chord !== null &&
      (chord === effectiveCombo(action, shortcuts) ||
        (shortcuts[id] === undefined && chord === alias))
    );
  };
  if (matches('editorZoomIn', 'Mod+Shift+=')) return clampSurfaceFont(current + 1);
  if (matches('editorZoomOut', 'Mod+Shift+-')) return clampSurfaceFont(current - 1);
  if (matches('editorZoomReset')) return DEFAULT_SURFACE_FONT;
  return null;
}
