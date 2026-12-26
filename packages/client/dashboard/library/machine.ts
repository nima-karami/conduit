import type {
  LibraryCopyCalls,
  LibraryMachineCalls as LibraryMachine,
} from '@conduit/workspace/contracts/client-host';
import { createContext } from 'react';
import type { Sign } from './approval';

export type {
  FolderPreview,
  Harness,
  LibraryCopyCalls,
  LibraryMachineCalls as LibraryMachine,
  LocalStatus,
  Preview,
} from '@conduit/workspace/contracts/client-host';
export const LibraryBridge = createContext<{
  machine?: LibraryMachine;
  /** Only this computer's own Desktop has one. */
  copy?: LibraryCopyCalls;
  openBrowser?(target: BrowserReview): void;
  target?: BrowserReview;
  sign?: Sign;
  enroll?(target: BrowserReview): Promise<void>;
}>({});

export type BrowserReview = { network: string } & (
  | { action: 'approve'; id: string; digest: string }
  | { action: 'erase'; path: string; paths: string[] }
);
