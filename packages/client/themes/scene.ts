import { THEMES, type ThemeId } from '@conduit/workspace/themes';

// see docs/plans/2026-12-24-theme-system.plan.md, "Contracts"

export interface SceneState {
  options: Record<string, string>;
  still: boolean;
}

export interface Scene {
  resize(width: number, height: number): void;
  draw(seconds: number): void;
  update(state: SceneState): void;
  /** Whether the last frame is the picture it was asked for, and not one on the way to it. */
  settled(): boolean;
  dispose(): void;
}

export type SceneFactory = (gl: WebGL2RenderingContext, state: SceneState) => Scene;

export type SceneThemeId = ThemeId;

export function hasScene(themeId: string): themeId is SceneThemeId {
  return THEMES.some((theme) => theme.id === themeId && theme.traits.ground === 'scene');
}

/** What the still picture of a look is called, in the theme's stylesheet and folder. */
export const stillName = (options: Record<string, string>) => Object.values(options).join('-');

/**
 * Canvas pixels per CSS pixel, whatever the screen's density. A scene sizes its shapes by it, so
 * they keep their size in any window. Half is enough for soft shapes under a fine dither.
 */
export const SCENE_SCALE = 0.5;

export type ToScene =
  | {
      type: 'start';
      canvas: OffscreenCanvas;
      themeId: SceneThemeId;
      state: SceneState;
      width: number;
      height: number;
      running: boolean;
      visible: boolean;
    }
  | { type: 'resize'; width: number; height: number }
  | { type: 'state'; state: SceneState }
  // Running moves the picture; visible but not running still draws whatever is new, once.
  | { type: 'run'; running: boolean; visible: boolean }
  | { type: 'dispose' };

export type FromScene = { type: 'drawn' } | { type: 'off'; reason: string; lost: boolean };
