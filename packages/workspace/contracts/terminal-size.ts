import type { TermGeometry } from '../protocol';

/** Who set the size, as one window sees it. `name` is the owner's machine; null when it is unknown or 'you'. */
export interface SizeOwnerState {
  owner: 'you' | 'other' | 'none';
  name: string | null;
}

/** A window that can own a session's size. `viewId` is null for a controller below minor 12. */
export type SizeViewer =
  | { kind: 'app' }
  | { kind: 'link'; machineId: string; viewId: string | null }
  | CloudSizeViewer;

export interface SizeReport {
  size: TermGeometry;
  claim: boolean;
}

export interface CloudSizeViewer {
  kind: 'cloud';
  deviceId: string;
  attach: string;
}

export interface SizeGrant {
  viewer: SizeViewer | null;
  generation: number;
}
