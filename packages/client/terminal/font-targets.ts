import type { GpuCoordinator } from './terminal-gpu';

/** What draws terminals. Here, so that fonts can load before the terminal code has. */
export type FontTarget = Pick<GpuCoordinator<unknown>, 'refreshFonts' | 'applyFontFamily'>;

const targets = new Set<FontTarget>();
export const addFontTarget = (target: FontTarget) => void targets.add(target);

export const fontTargets: FontTarget = {
  refreshFonts() {
    for (const target of targets) target.refreshFonts();
  },
  applyFontFamily(family) {
    for (const target of targets) target.applyFontFamily(family);
  },
};
