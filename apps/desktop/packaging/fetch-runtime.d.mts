export interface RuntimePin {
  version: string;
  url: string;
  /** The same bytes elsewhere, for when `url` can't be reached. */
  mirror?: string;
  sha256: string;
  /** An archive pin's extracted binary, which a push verifies against (see ensurePinned). */
  binSha256?: string;
  omit?: string[];
  /** Path under the vendor dir: the file itself, or the dir an archive is extracted into. */
  dest: string;
  archive?: 'zip' | 'tar.gz';
  stripComponents?: number;
  /** Archive entries renamed after extraction, `{ from: to }`. */
  rename?: Record<string, string>;
}
export interface FetchDeps {
  vendorDir: string;
  download?: (url: string, file: string) => Promise<void>;
  extractZip?: (zip: string, dir: string) => Promise<void>;
  extractTar?: (archive: string, dir: string, stripComponents: number) => Promise<void>;
}
export function ensurePinned(pin: RuntimePin, deps: FetchDeps): Promise<'skipped' | 'fetched'>;
export function fetchRuntime(
  options: FetchDeps & {
    pins: Record<string, Record<string, RuntimePin>>;
    platform?: NodeJS.Platform;
    arch?: string;
    log?: (line: string) => void;
  },
): Promise<void>;

export function httpDownload(url: string, file: string, pauses?: number[]): Promise<void>;
