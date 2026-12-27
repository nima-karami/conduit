import type { SurfaceSpec } from '../motion/surfaces';
import type { GroupIndex } from './doc-groups';

const PANELS: Record<GroupIndex, SurfaceSpec> = {
  1: { id: 'main', layer: 'page', rides: true },
  2: { id: 'split', layer: 'page', home: 'main', rides: true },
};
export const groupPanel = (group: GroupIndex): SurfaceSpec => PANELS[group];

/** The open tab is one shape with the panel under it; the strip around it is only uncovered. */
export function groupTab(group: GroupIndex, panel: () => Element | null): SurfaceSpec {
  const { id, layer } = PANELS[group];
  return { id: `${id}-tab`, layer, joined: id, panel };
}
