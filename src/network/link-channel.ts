import type { LinkFrame } from '../contracts/link-protocol';

export type LinkChannel = 'dialed' | 'accepted';
export type FrameLane = 'control' | 'served' | 'either';

const LANES: Record<LinkFrame['t'], FrameLane> = {
  hello: 'either',
  'hello.proof': 'either',
  ping: 'either',
  pong: 'either',
  bye: 'either',
  revoked: 'either',
  owner: 'either',
  'owner.ack': 'either',
  caps: 'either',
  msg: 'either',
  ack: 'either',
  receipt: 'either',
  snapshot: 'served',
  'guest.directory': 'either',
  'view.open': 'either',
  'view.opened': 'either',
  'view.data': 'either',
  'view.owner': 'either',
  'view.size': 'either',
  'view.end': 'either',
  'view.close': 'either',
  'drive.input': 'control',
  'drive.size': 'control',
  'drive.resize': 'control',
  'drive.open': 'control',
  'drive.close': 'control',
  'drive.result': 'served',
  'drive.discard': 'control',
  'drive.stage': 'control',
  'drive.staged': 'served',
  call: 'control',
  'call.result': 'served',
  'library.call': 'served',
  'library.result': 'control',
  'fs.req': 'control',
  'fs.res': 'served',
  'fs.write': 'control',
  'fs.watch': 'control',
  'fs.unwatch': 'control',
  'fs.changed': 'served',
  'git.req': 'control',
  'git.res': 'served',
  'request.mirror': 'served',
  'request.answer': 'control',
  'request.answered': 'served',
  'policy.changed': 'served',
  'policy.push': 'control',
  'policy.pushed': 'served',
  'policy.revoke': 'control',
};

export const frameLane = (type: LinkFrame['t']): FrameLane => LANES[type];

export function sendChannel(lane: FrameLane, up: Record<LinkChannel, boolean>): LinkChannel | null {
  if (lane !== 'served' && up.dialed) return 'dialed';
  if (lane !== 'control' && up.accepted) return 'accepted';
  return null;
}

export function admits(lane: FrameLane, channel: LinkChannel): boolean {
  return lane === 'either' || channel === (lane === 'control' ? 'accepted' : 'dialed');
}
