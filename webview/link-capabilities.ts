import type { NetworkLinkView } from '../src/contracts/network-state';
import type { Capability } from '../src/contracts/remote-principal';

export function ownCapabilityValue(
  link: NetworkLinkView,
  capability: Capability,
  sshController: boolean,
): boolean | undefined {
  return capability === 'drive' && sshController
    ? link.peerCapabilities?.drive
    : link.capabilities[capability];
}

export function sshDriveHint(value: boolean | undefined): string {
  if (value === undefined) return 'SSH access is unknown while offline';
  return value ? 'Granted by your SSH login' : 'Not granted by your SSH login';
}
