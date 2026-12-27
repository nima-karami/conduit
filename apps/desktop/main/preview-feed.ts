import { versionOrder } from '@conduit/workspace/contracts/server-protocol';
import { isPreview } from '../../../packages/workspace/workbench/changelog';

/** Where electron-builder publishes; the test holds it to package.json. */
export const REPOSITORY = { owner: 'nima-karami', repo: 'conduit' };
const RELEASES = `https://github.com/${REPOSITORY.owner}/${REPOSITORY.repo}/releases`;

export interface ListedRelease {
  tag_name: string;
  draft: boolean;
  assets: { name: string; state: string }[];
}
export interface PreviewChoice {
  /** The Preview to offer: newer than the installed version, with this system's files. */
  offer?: string;
  /** A newer Preview that this system can't have yet. */
  notReady?: string;
  /** No Preview was ever published. */
  none?: boolean;
}

/** The update file that electron-updater asks for on this system (its Provider.js). */
export function updateFileName(platform: string, arch: string): string {
  if (platform === 'darwin') return 'latest-mac.yml';
  if (platform === 'linux') return arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${arch}.yml`;
  return 'latest.yml';
}

const isNewer = (a: string, b: string) =>
  versionOrder({ generation: 0, version: a }, { generation: 0, version: b }) === 'appNewer';

/** Each system has its own newest Preview. see docs/specs/2026-12-26-preview-and-stable.md §3 */
export function choosePreview(
  releases: readonly ListedRelease[],
  installed: string,
  updateFile: string,
): PreviewChoice {
  const previews = releases
    .filter((release) => !release.draft && isPreview(release.tag_name.replace(/^v/, '')))
    .map((release) => ({
      version: release.tag_name.replace(/^v/, ''),
      // GitHub lists a file while it is still being uploaded.
      ready: release.assets.some((a) => a.name === updateFile && a.state === 'uploaded'),
    }))
    .sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1));
  if (!previews.length) return { none: true };
  const [newest] = previews;
  const best = previews.find((preview) => preview.ready);
  return {
    ...(best && isNewer(best.version, installed) ? { offer: best.version } : {}),
    ...(!newest.ready && isNewer(newest.version, installed) ? { notReady: newest.version } : {}),
  };
}

export async function listReleases(
  fetchJson: (url: string, init: RequestInit) => Promise<Response>,
): Promise<ListedRelease[]> {
  const url = `https://api.github.com/repos/${REPOSITORY.owner}/${REPOSITORY.repo}/releases?per_page=100`;
  const response = await fetchJson(url, {
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw Object.assign(new Error(`The release list answered ${response.status}`), {
      statusCode: response.status,
    });
  return (await response.json()) as ListedRelease[];
}

/** No channel is set with it: this provider has no way back from `preview.yml` to `latest.yml`. */
export const previewFeed = (version: string) => ({
  provider: 'generic' as const,
  url: `${RELEASES}/download/v${version}`,
  useMultipleRangeRequest: false,
});
