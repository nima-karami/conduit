export function withSweepPass<Session, Result>(
  options: {
    launch: () => Promise<Session>;
    release: (session: Session) => Promise<void> | void;
    signal: AbortSignal;
    log?: (message: string) => void;
  },
  run: (session: Session) => Promise<Result> | Result,
): Promise<Result>;

interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Finding {
  union: { left: number; top: number; right: number; bottom: number };
}

interface ScreenshotPage {
  screenshot(options: {
    path: string;
    clip: Clip;
    scale: 'css';
    timeout: number;
  }): Promise<unknown>;
}

interface CropPage extends ScreenshotPage {
  evaluate(readViewport: () => { w: number; h: number }): Promise<{ w: number; h: number }>;
}

export function captureSweepCrop(
  page: ScreenshotPage,
  finding: Finding | null,
  path: string,
  options: { clip: Clip },
  log?: (message: string) => void,
): Promise<Clip | null>;
export function captureSweepCrop(
  page: CropPage,
  finding: Finding,
  path: string,
  options?: { clip?: Clip },
  log?: (message: string) => void,
): Promise<Clip | null>;

export function applyRecropClips(
  findings: { id: string; clip?: Clip | null }[],
  clips: ReadonlyMap<string, Clip | null>,
): void;
