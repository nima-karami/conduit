import { versionOrder } from '@conduit/workspace/contracts/version-order';
import { isPreview } from '../../../../packages/workspace/workbench/changelog';

export function releaseNotesDecision(
  currentVersion: string,
  lastSeenVersion: string | undefined,
  notes: string | null,
  settingsFileExistedAtLoad: boolean,
): { showToast: boolean; persistVersion: string | null } {
  if (!isPublished(currentVersion)) return { showToast: false, persistVersion: null };
  if (!settingsFileExistedAtLoad) {
    return { showToast: false, persistVersion: currentVersion };
  }
  if (!lastSeenVersion) {
    return notes
      ? { showToast: true, persistVersion: null }
      : { showToast: false, persistVersion: null };
  }
  if (!isPublished(lastSeenVersion)) return { showToast: false, persistVersion: null };
  if (!notes || !isNewer(currentVersion, lastSeenVersion)) {
    return { showToast: false, persistVersion: null };
  }
  return { showToast: true, persistVersion: null };
}

export function releaseNotesAckVersion(
  offeredVersion: string | undefined,
  acknowledgedVersion: string,
): string | null {
  return offeredVersion === acknowledgedVersion && isPublished(acknowledgedVersion)
    ? acknowledgedVersion
    : null;
}

/** A Stable or a Preview; anything else was built by hand. */
const isPublished = (version: string) => /^\d+\.\d+\.\d+$/.test(version) || isPreview(version);

const isNewer = (a: string, b: string) =>
  versionOrder({ generation: 0, version: a }, { generation: 0, version: b }) === 'appNewer';
