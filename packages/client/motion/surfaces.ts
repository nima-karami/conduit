import { type RefObject, useLayoutEffect, useRef } from 'react';
import type { Paint } from './shapes';

// see docs/plans/2026-12-25-final-design.plan.md, Part B

/**
 * Which panels are drawn together. Those of a page become each other (./sections.ts). A view is
 * no panel: it is what stands on its `home`, where that changes while the panel stays.
 */
export type SurfaceLayer = 'page' | 'bar' | 'dialog' | 'toast' | 'menu' | 'pour' | 'view';

/** How a dropdown comes out of what opened it (./pour.ts). Without one it is a drop at its `from`. */
export interface Pouring {
  /** The way it runs. */
  toward: 'left' | 'up' | 'right' | 'down';
  /** The colours of the surface it comes out of. */
  paint: Paint;
  /** The control it is one shape with while it is open. */
  joined?: () => HTMLElement | null;
  /** The frame it comes out from under. */
  under?: () => HTMLElement | null;
}

/** How a dialog leaves what was pressed and goes back into it (./pop.ts). */
export interface Popping {
  /** The colours of what it leaves. Without them it has its own. */
  paint: Paint | null;
  /** What was pressed, where it stands or last stood. */
  from: () => DOMRect | null;
  /** That, while it is in the page and one surface with the dialog. */
  leaves: () => HTMLElement | null;
  /** What it goes back into, and whether the two are one surface. */
  returns: () => { control: HTMLElement; joined: boolean } | null;
}

/** A row that a person has removed (./moving-rows.ts), for the notice that it becomes. */
export interface Removal {
  readonly id: string;
  /** The colours of what the row stood on. */
  readonly paint: Paint;
}

export interface SurfaceSpec {
  /** Stable across pages. In the page what counts is where panels stand (./section-plan.ts). */
  id: string;
  layer: SurfaceLayer;
  /** The surface it grows out of and returns into. */
  home?: string;
  /** The control that opened it. */
  from?: () => DOMRect | null;
  /** The surface it stays attached to while open. */
  joined?: string;
  pours?: Pouring | undefined;
  /** For a dialog. */
  pops?: Popping | undefined;
  /** The removed row that this notice is made of. */
  removal?: Removal | undefined;
  /** What it shows, where that can change without another element: other content is uncovered anew. */
  shows?: string;
  /** Where it stands, if that can change without its size. */
  stands?: string;
  /** What is on it, and on what is joined to it, goes along when it stands somewhere else. */
  rides?: boolean;
  /** It has no panel: it stands on the background, once nothing that moves is over its place. */
  bare?: boolean;
  /** The part of the element that is the panel, where it is not all of it. */
  panel?: () => Element | null;
}

export interface Surface {
  readonly element: HTMLElement;
  spec: SurfaceSpec;
}
export interface SurfaceWatcher {
  added(surface: Surface): void;
  /** Its element is still in the page. */
  removed(surface: Surface): void;
  changed(surface: Surface): void;
}

const surfaces = new Set<Surface>();
let watcher: SurfaceWatcher | null = null;

export function watchSurfaces(next: SurfaceWatcher): () => void {
  watcher = next;
  for (const surface of surfaces) next.added(surface);
  return () => {
    if (watcher === next) watcher = null;
  };
}

/** The surfaces in the page now. */
export const standing = (): readonly Surface[] => [...surfaces];

function add(element: HTMLElement, spec: SurfaceSpec): Surface {
  const surface = { element, spec };
  surfaces.add(surface);
  watcher?.added(surface);
  return surface;
}
function remove(surface: Surface | null) {
  if (surface && surfaces.delete(surface)) watcher?.removed(surface);
}

/**
 * The element is a panel that takes part in the motion. Its page may hold any number of them, and
 * a page that is only hidden keeps its own: of several with one id, the visible one counts.
 */
export function useSurface(ref: RefObject<HTMLElement | null>, spec: SurfaceSpec | null): void {
  const surface = useRef<Surface | null>(null);
  useLayoutEffect(() => {
    const element = spec && ref.current;
    const known = surface.current;
    if (spec && known && known.element === element && known.spec.id === spec.id) {
      const other = known.spec.shows !== spec.shows || known.spec.stands !== spec.stands;
      known.spec = spec;
      if (other) watcher?.changed(known);
      return;
    }
    remove(known);
    surface.current = spec && element ? add(element, spec) : null;
  });
  useLayoutEffect(
    () => () => {
      remove(surface.current);
      surface.current = null;
    },
    [],
  );
}
