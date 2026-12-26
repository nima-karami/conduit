import type { Level, Role } from '@conduit/protocol/network/access';

const LEVEL: Record<Level, string> = { view: 'View', control: 'Control', 'control-start': 'Start' };
const ONLY: Record<Level, string> = {
  view: 'only view',
  control: 'view and control, not start agents',
  'control-start': 'do all three',
};
const names = (list: readonly string[]) => new Intl.ListFormat('en').format(list);
const DAY = 86_400_000;

export const SHARING_STR = {
  level: LEVEL,
  names,
  cancel: 'Cancel',
  back: 'Back',
  share: 'Share',
  shareTitle: (what: string) => `Share ${what}`,
  people: 'People',
  peoplePlaceholder: 'Name or email',
  noPeople: 'Nobody else is in your network',
  noMatch: 'Nothing matches',
  removePerson: (person: string) => `Remove ${person}`,
  levels: 'Access',
  tooHigh: (person: string, role: Pick<Role, 'name' | 'maxLevel'>) =>
    `${person} is a ${role.name}, who can ${ONLY[role.maxLevel]}.`,
  roleTooHigh: (role: Pick<Role, 'name' | 'maxLevel'>) =>
    `A ${role.name} can ${ONLY[role.maxLevel]}.`,
  agentsToo: (people: readonly string[]) =>
    people.length === 1 ? `${people[0]}’s agents too` : 'Their agents too',
  agentsAt: (person: string, level: Level) => `${person}’s agents: ${LEVEL[level]}`,
  you: 'You',
  access: (person: string) => `${person}’s access`,
  through: (space: string) => `Through ${space}`,
  stop: 'Stop sharing',
  spaceLater: 'View only, now and what’s added later',
  libraryFailed: 'Its Library items couldn’t be read.',
  itsFolder: 'Its folder',
  everything: 'Every agent and folder on it',
  controlTitle: (people: readonly string[]) => `Give ${names(people)} control?`,
  controlEffect: (people: readonly string[], machines: readonly string[], machine: boolean) =>
    `${names(people)} can do anything you can on ${names(machines)}, and reach your other machines through ${machine ? 'its agents' : 'this agent'}.`,
  giveControl: 'Give control',
  shareFailed: (people: readonly string[], why: string) =>
    `Couldn’t share with ${names(people)}. ${why}`,
  gone: 'This isn’t there any more.',
};

export const INVITE_STR = {
  title: 'Invite',
  email: 'Email',
  role: 'Role',
  share: 'Share',
  add: 'Share something',
  nothingToShare: 'You have nothing to share yet',
  remove: (what: string) => `Don’t share ${what}`,
  levelOf: (what: string) => `Access to ${what}`,
  copyLink: 'Copy link',
  copied: 'Copied',
  link: 'Link',
  send: 'Send',
  notMailed: 'The email couldn’t be sent. Send them this link instead.',
  done: 'Done',
  tooMany: 'There are too many invites already. Cancel one, or try again tomorrow.',
  daysLeft: (until: number, now = Date.now()) => {
    const days = Math.ceil((until - now) / DAY);
    return days <= 1 ? 'Last day' : `${days} days left`;
  },
};

export const JOIN_STR = {
  title: (network: string) => `Join ${network}?`,
  tab: (network: string) => `Join ${network}`,
  from: (person: string, role: string) => `${person} invites you as ${role}`,
  join: 'Join',
  decline: 'Decline',
  other: 'Use another account',
  over: 'This invite can’t be used any more',
  askNew: 'Ask for a new one.',
  notYours: 'This invite is for another account.',
  waiting: (person: string) => `Waiting for ${person}`,
  waitingWhy: (person: string) => `You’re in once ${person} confirms it’s you.`,
  declined: 'Nothing was joined',
  already: (network: string) => `You were already in ${network}`,
  open: 'Open Conduit',
  bringTitle: 'Bring your machines?',
  bring: 'Bring',
  skip: 'Skip',
};

export const NETWORK_STR = {
  title: 'Network',
  name: 'Name',
  save: 'Save',
  owner: 'Owner',
  handOver: 'Hand over…',
  handOverTitle: (network: string) => `Hand over ${network}`,
  handOverEffect: (person: string) => `You become an Admin once ${person} accepts.`,
  handOverAction: 'Hand over',
  replaces: (person?: string) =>
    person
      ? `This takes back the hand-over to ${person}.`
      : 'This takes back a hand-over that waits for an answer.',
  nobody: 'Nobody else is in this network.',
  waitingFor: (person?: string) => (person ? `Waiting for ${person}` : 'Waiting for an answer'),
  cancelHandOver: 'Cancel hand-over',
  offered: (network: string, person?: string) =>
    person ? `${person} wants to hand ${network} to you` : `You’re offered ${network}`,
  accept: 'Accept',
  decline: 'Decline',
  delete: 'Delete network…',
  deleteTitle: (network: string) => `Delete ${network}?`,
  deleteEffect: 'Its Library and everyone’s access are deleted. Machines stay with their owners.',
  type: (network: string) => `Type “${network}”`,
  deleteAction: 'Delete',
  leave: 'Leave network…',
  leaveTitle: (network: string) => `Leave ${network}?`,
  /** Empty when there are none. */
  machinesLeave: (who: string, effect: { machines: number; people: number } | null) => {
    if (!effect) return `Any machines ${who} brought here leave, and others lose access to them.`;
    const { machines, people } = effect;
    if (machines === 0) return '';
    const leave =
      machines === 1
        ? `1 machine ${who} brought here leaves`
        : `${machines} machines ${who} brought here leave`;
    const them = machines === 1 ? 'it' : 'them';
    if (people === 0) return `${leave}.`;
    return `${leave}, and ${people === 1 ? '1 person loses' : `${people} people lose`} access to ${them}.`;
  },
  leaveEffect: 'Access ends both ways.',
  leaveAction: 'Leave',
};

export const ASK_STR = {
  ask: 'Ask for access',
  asked: 'Asked',
  cancel: 'Cancel your request',
};
