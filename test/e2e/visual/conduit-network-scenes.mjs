// Scene names match docs/plans/2026-12-20-conduit-network.plan.md's reference filenames.
// Capture the iframe after its play function completes so the fixture has reached the scene.
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

function scene(group, story, viewport = desktop) {
  return { storyId: `screens-conduit-network-${group}--${story}`, viewport };
}

export const CONDUIT_NETWORK_SCENES = {
  'devices-sign-in': scene('devices', 'sign-in-form'),
  'devices-list': scene('devices', 'enrolled'),
  'devices-recovery': scene('devices', 'recovery'),
  'devices-temporary': scene('devices', 'temporary'),
  'devices-sync': scene('devices', 'sync'),
  'devices-import': scene('devices', 'import-failure'),
  'sessions-empty': scene('sessions', 'empty'),
  'sessions-tree': scene('sessions', 'tree'),
  'sessions-terminal': scene('sessions', 'terminal'),
  'sessions-phone': scene('sessions', 'phone-terminal', phone),
  'sessions-action': scene('sessions', 'launch'),
  'library-browse': scene('library', 'empty'),
  'library-recovery': scene('library', 'unavailable'),
  'library-draft': scene('library', 'draft'),
  'review-decision': scene('library', 'review-queue'),
  'review-recovery': scene('library', 'review-recovery'),
  'reports-delivery': scene('sessions', 'reports-retry'),
  history: scene('library', 'history'),
  'limit-reached': scene('library', 'limit-reached'),
  'locate-missing-home': {
    storyId: 'components-agents-missinghomestate--on-another-machine',
    viewport: desktop,
  },
  'locate-folder': {
    storyId: 'components-agents-missinghomestate--locate-on-another-machine',
    viewport: desktop,
  },
  'timed-maybe-not-delivered': {
    storyId: 'components-agents-timedmessagedialog--maybe-not-delivered',
    viewport: desktop,
  },
  'bell-maybe-not-delivered': {
    storyId: 'components-messages-needsyou--maybe-not-delivered',
    viewport: desktop,
  },
  'request-maybe-not-delivered': {
    storyId: 'components-messages-requesttemplate--maybe-not-delivered',
    viewport: desktop,
  },
};
