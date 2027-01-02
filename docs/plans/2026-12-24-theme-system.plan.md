# Theme system and the Liquid Night theme

> The [approved Settings plan](2026-12-29-settings.plan.md#decided-on-2027-01-01) sets the current appearance choices and replaces the motion options with one Animations switch.

Tier: FULL. Owner, 2026-12-24: implement the Liquid Night prototype in the app; other themes may
change if that is hard; "IDEALLY, we should have a ROBUST solution to be able to create very
creative themes".

## Changed by the owner, 2026-12-24 (later the same day)

"Just get rid of the old themes and let's just have the Liquid theme." Liquid Night is the only
theme; Aero Light, Aero Dark and Neon are deleted, with light mode and every token, trait and rule
only they used. The registry, the folder per theme and the guard stay, so a second theme is one
entry and one file. This replaces decision 1, reduces the traits in decision 3 to `data-ground`,
and joins lanes T1 and T3 into one (on-engine). There is no pixel comparison with the old themes.
A stored theme that no longer exists is read as Liquid Night; pinned fonts, code colour and icons stay.

## Decisions

1. Four themes: `aero` ("Aero Light"), `aero-dark` ("Aero Dark"), `liquid-night` ("Liquid Night",
   dark only), `neon` ("Neon"). Existing ids stay, so no stored setting migrates.
   The default theme stays Aero Dark.
2. **A theme is one folder.** `packages/client/themes/<id>/theme.css` holds its values.
   Its facts live once in `packages/workspace/themes/registry.ts`, because Desktop's main process
   needs them before a page exists. Pickers, settings defaults, the window's first colour, the
   window padding, Storybook and the tests all read that registry. No second list anywhere.
3. **Component CSS never names a theme.** A theme sets tokens and *traits*. A trait is a reusable
   treatment set as a `data-*` attribute on `<html>`, written once in `packages/client/themes/traits/`:
   | Trait | Values | Today |
   |---|---|---|
   | `data-shape` | `round`, `chamfer` | Neon's cut corners, square icons and joins |
   | `data-frame` | `floating`, `flush` | Neon's edge-to-edge panels, tabs, status bar |
   | `data-marks` | `solid`, `outline` | Neon's agent marks and icon geometry |
   | `data-code` | `same`, `ink` | Aero's dark code surfaces inside light chrome |
   | `data-ground` | `plain`, `scene` | a drawn background behind the panels |
   A guard test fails when a theme id appears in CSS or client code outside `themes/` and the registry.
4. **A scene is optional and can never hurt the app.** It is drawn by its own worker on an
   OffscreenCanvas, so it takes no time from typing and no WebGL context from the terminals. It is
   loaded only when a theme with a scene is on. At most 30 frames a second at reduced resolution;
   stopped while the window is hidden or unfocused; one still frame under reduced motion; the
   theme's plain CSS ground when there is no GPU, no WebGL2, or the context is lost.
   Themes are ours, in the source: no user shaders and no wallpaper setting come back.
5. A theme may declare `options`, shown under its picture in Appearance. Liquid Night has one,
   Colour: Magenta (default), Violet, Ember, Lagoon. The other tuned values are fixed at the
   owner's: Surface 11, Glow 33, See-through 0, Flow 100, Border white 21.
6. Selected is one treatment in every theme: soft accent fill, no outline (except the ring on the
   chosen theme picture and drop targets).
7. Out of scope: the morphing-panel motion and spaces shown by name.
   Superseded 2026-12-25: both are built, see `docs/plans/2026-12-25-final-design.plan.md`.

## Contracts (fixed; a lane that needs a change stops and reports)

```ts
// packages/workspace/themes/registry.ts  — data only, no DOM, no CSS
export type ThemeId = 'aero' | 'aero-dark' | 'liquid-night' | 'neon';
export interface ThemeTraits {
  shape: 'round' | 'chamfer'; frame: 'floating' | 'flush';
  marks: 'solid' | 'outline'; code: 'same' | 'ink'; ground: 'plain' | 'scene';
}
export interface ThemeOption { id: string; label: string; default: string;
  choices: readonly { id: string; label: string; swatch: string }[] }
export interface ThemeDefinition {
  id: ThemeId; label: string; scheme: 'light' | 'dark';
  ground: string;                       // opaque, first paint of the window
  swatch: readonly [string, string, string];
  fontUi: string; fontMono: string; iconPack: IconPack; surfaceColor: string;
  traits: ThemeTraits; options: readonly ThemeOption[];
}
export const THEMES: readonly ThemeDefinition[];
export const DEFAULT_THEME: ThemeId;     // 'aero-dark'
export function themeById(id: string | undefined): ThemeDefinition;   // unknown -> default

// AppSettings gains: themeOptions: Record<string, Record<string, string>>  (theme id -> option id -> choice id)
// Unknown themes, options and choices are dropped when settings are read. Applied as data-opt-<option>="<choice>".

// packages/client/themes/scene.ts
export interface SceneState { options: Record<string, string>; still: boolean }
export interface Scene {                 // runs inside the worker
  resize(width: number, height: number): void;      // device pixels, already reduced
  draw(seconds: number): void;
  update(state: SceneState): void;
  dispose(): void;
}
export type SceneFactory = (gl: WebGL2RenderingContext, state: SceneState) => Scene;
// packages/client/themes/scene-ground.tsx
export function SceneGround(props: { themeId: string; options: Record<string, string>; reduceMotion: boolean }): JSX.Element | null;
```

## Lanes

- **T1 Foundation** (on-engine). Owns `packages/workspace/themes/`, `packages/workspace/settings.ts`
  theme parts, `packages/client/themes/**/*.css`, `packages/client/appearance/themes.ts`,
  the theme rules in `packages/client/styles.css`, Desktop's `theme-ground.ts`/`window-chrome.ts`,
  Storybook's theme list, the theme tests, the Appearance section of settings, `docs/adr/`.
  Moves today's three themes over with **no visible change**. Check: a script renders a fixed set of
  stories in the three themes before and after and compares pixels; difference 0.
- **T2 Scene** (on-workbench). Owns `packages/client/themes/scene*.ts(x)`,
  `packages/client/themes/liquid-night/scene.ts`, their tests and stories. Edits nothing else.
- **T3 Liquid Night** (after T1 and T2 merge). `themes/liquid-night/theme.css`, registry entry,
  option in Appearance, terminal/editor/diff/diagram colours, mounting `SceneGround`, stories, e2e.
  Check: every existing contrast test covers it; pictures beside the prototype.

| Changed data | Produced by | Consumed by |
|---|---|---|
| theme facts | registry | settings, Desktop window, pickers, palette, Storybook, tests |
| traits on `<html>` | the settings provider, the browser's first paint | trait CSS |
| palette read from CSS | theme.css | terminal, Monaco, Mermaid (re-read on theme and option change) |

If a task's assumption is wrong, stop and report; fix the misaligned piece, never route around it.

SURFACES: every screen in Liquid Night; reference: the prototype artboard (the lead captures it into
`design/reference/liquid-night/` before T3 starts). Aero and Neon: unchanged.
