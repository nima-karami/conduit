# ADR 0010: Themes are a registry entry and a stylesheet

**Status:** accepted · **Date:** 2026-12-24
**Plan:** `docs/plans/2026-12-24-theme-system.plan.md`

## Context

A theme's rules were spread through one stylesheet and its facts copied into settings, the Desktop
window and Storybook, so a new look meant finding all of them. The owner then removed the three old
themes: Liquid Night is the one theme, and a light counterpart with the same shape is expected.

## Decision

1. **Facts live once**, in `packages/workspace/themes/registry.ts`: data only, so Desktop's main
   process and plain Node scripts read it before there is a page. `scheme` decides light or dark
   for everything with a built-in palette (Monaco, Mermaid, `color-scheme`).
2. **A family is what its modes share.** `themes/<family>/shape.css` holds radii, type, label and
   selection treatment; `themes/<id>/theme.css` holds only colour, shadow and wash. Both are on
   `:root`.
3. **Component CSS never names a theme.** It reads tokens. A difference no token can express is a
   *trait*, a `data-*` attribute on `<html>`; the only one is `ground` (`plain` or `scene`).
   `test/repository/theme-names.test.ts` holds this.
4. **Options belong to the family**, so a picked colour stays when the mode changes. They are
   stored as `themeOptions[family]` (unknown ones dropped on read) and reach CSS as
   `data-opt-<option>="<choice>"`. A choice may bring options of its own: each background has its
   colours and remembers the one picked, stored as `colour-<background>`.
5. **A removed theme id is read as the default.** A pinned font, code colour or icon pack stays.

6. **Motion belongs to the app, not to a theme.** It lives in `packages/client/motion/` and draws in
   the theme's tokens. At rest, CSS alone draws every surface; the motion layer only draws while
   something moves and must end on the resting shape. The approved design is
   `docs/plans/2026-12-25-final-design.plan.md`, Part B, with its pictures in
   `design/reference/liquid-night/`.

## Adding a theme

1. Add its entry to the registry, and its id to `ThemeId`.
2. Add `packages/client/themes/<id>/theme.css` and import it from
   `packages/client/themes/index.css`. A second theme's blocks must be scoped
   `:root[data-theme="<id>"]`; only the default sits on bare `:root`.
3. A new family adds its own `shape.css`. A `scene` ground adds its factory in
   `themes/scene-worker.ts`.

## Adding a background to Liquid Night

1. Its name and colours in the registry.
2. Its scene, by the same ids, in `packages/client/themes/liquid-night/backgrounds.ts`. Nothing
   moves by a time that grows for ever: a clock there says after what period it repeats.
3. Its accents and still pictures in `backgrounds.css` and `stills/`. The picture is the scene at
   its still moment, for the picker and for a machine without a GPU. Run
   `npm run design:background-stills` on macOS to generate the pictures from the scene factory at
   the drawing size of a 1440 × 900 window.

`backgrounds.test.ts` fails until all three agree.

The worker keeps one scene program. For a moving background change, it preserves the previous
frame in a texture and fades it over the incoming scene, which starts at its own still moment.

The palette shows its theme commands once there are two. Appearance has no theme picker, so a second
theme brings one.
