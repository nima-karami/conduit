// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../workspace/conduit-mcp/policy-profiles';
import type {
  PolicyEditResult,
  PolicyUiState,
  Profile,
} from '../../workspace/conduit-mcp/policy-types';
import { PermissionsRoles } from './permissions-roles';

const api = vi.hoisted(() => ({
  state: {
    policy: {
      editToken: 'v1',
      readOnly: false,
      profiles: [] as Profile[],
      assignments: [] as PolicyUiState['assignments'],
    },
  },
  reviewLocalPolicy: vi.fn(),
  saveProfile: vi.fn(),
  deleteProfile: vi.fn(),
}));
vi.mock('../messages/use-conduit-mcp', () => ({ useConduitMcp: () => api }));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

const selectRole = async (host: HTMLElement, name: string) => {
  const row = [...host.querySelectorAll('tbody tr')].find((tr) =>
    tr.querySelector('th')?.textContent?.startsWith(name),
  );
  expect(row).toBeTruthy();
  await act(async () => (row as HTMLElement).click());
};

it('reviews the frozen copy and requires confirmation before saving its digest', async () => {
  api.reviewLocalPolicy.mockImplementation(async ({ profile }: { profile: Profile }) => ({
    ok: true,
    requiresNativeReview: true,
    digest: 'reviewed',
    profileDisplay: {
      before: null,
      after: profile,
      optedInPoints: [{ kind: 'default' }],
      affectedSessions: [{ sessionId: 's1', family: 'claude', point: { kind: 'default' } }],
      truncated: false,
    },
  }));
  api.saveProfile.mockResolvedValue({ ok: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsRoles
        libraryHere
        onViewAgents={() => {}}
        serverConnected
        mcp={api as never}
        registerBack={() => {}}
        sessions={[{ id: 's1', name: 'Lane one' } as import('../../workspace/types').Session]}
      />,
    ),
  );
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find(
      (element) => element.textContent === label || element.getAttribute('aria-label') === label,
    );
    expect(button).toBeTruthy();
    await act(async () => button?.click());
  };
  await selectRole(host, BUILT_IN_PROFILES[0].name);
  await click('Duplicate role');
  await click('Review and save');
  expect(api.reviewLocalPolicy).toHaveBeenCalledOnce();
  expect(api.saveProfile).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Before');
  expect(host.textContent).toContain('After');
  expect(host.textContent).toContain('Tool rules in the new role');
  expect(host.textContent).toContain('open_session');
  expect(host.textContent).toContain('Default assignment');
  expect(host.textContent).toContain('Lane one · claude · default assignment');
  const candidate = api.reviewLocalPolicy.mock.calls[0][0].profile;
  expect(candidate.builtIn).toBe(false);
  await click('Confirm and save');
  expect(api.saveProfile).toHaveBeenCalledWith(candidate, 'v1', 'reviewed');
  await act(async () => root.unmount());
});

it('opens Sessions by default and reveals other groups and options on demand', async () => {
  const profile: Profile = {
    ...structuredClone(BUILT_IN_PROFILES[1]),
    id: 'p-custom',
    name: 'Custom',
    builtIn: false,
  };
  api.state.policy.profiles = [profile];
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsRoles
        libraryHere
        onViewAgents={() => {}}
        serverConnected
        mcp={api as never}
        sessions={[]}
        registerBack={() => {}}
      />,
    ),
  );
  await selectRole(host, 'Custom');
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Edit')?.click(),
  );
  expect(host.querySelector('[aria-label="open_session decision"]')).toBeTruthy();
  expect(host.querySelector('[aria-label="send_message decision"]')).toBeNull();
  expect(host.querySelector('.permissions-profile-editor .permissions-pill')).toBeTruthy();
  const messaging = [...host.querySelectorAll('summary')].find((s) =>
    s.textContent?.startsWith('Messaging'),
  );
  await act(async () => messaging?.click());
  expect(host.querySelector('[aria-label="send_message decision"]')).toBeTruthy();
  const row = host.querySelector('[aria-label="open_session decision"]')?.closest('.policyrow');
  expect(row?.querySelector('.selectfield')).toBeNull();
  const more = [...(row?.querySelectorAll('summary') ?? [])].find(
    (s) => s.textContent === 'More options',
  );
  await act(async () => more?.click());
  expect(row?.querySelector('.selectfield')).toBeTruthy();
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('shows only changed custom rules, including their conditions, in the review', async () => {
  const profile: Profile = {
    ...structuredClone(BUILT_IN_PROFILES[1]),
    id: 'p-custom',
    name: 'Custom',
    builtIn: false,
  };
  api.state.policy.profiles = [profile];
  api.reviewLocalPolicy.mockImplementation(
    async ({ profile: candidate }: { profile: Profile }) => ({
      ok: true,
      requiresNativeReview: false,
      profileDisplay: {
        before: profile,
        after: candidate,
        optedInPoints: [],
        affectedSessions: [],
        truncated: false,
      },
    }),
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsRoles
        libraryHere
        onViewAgents={() => {}}
        serverConnected
        mcp={api as never}
        sessions={[]}
        registerBack={() => {}}
      />,
    ),
  );
  const row = [...host.querySelectorAll<HTMLElement>('tbody tr')].find((tr) =>
    tr.querySelector('th')?.textContent?.startsWith('Custom'),
  );
  await act(async () => {
    row?.focus();
    row?.click();
  });
  const edit = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Edit');
  await act(async () => edit?.click());
  const group = host.querySelector('[aria-label="open_session decision"]');
  const next = profile.rules.open_session.decision === 'deny' ? 'allow' : 'deny';
  await act(async () => group?.querySelector<HTMLButtonElement>(`[data-seg="${next}"]`)?.click());
  const review = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === 'Review and save',
  );
  await act(async () => review?.click());
  const rows = [...host.querySelectorAll('tbody tr')];
  const changed = rows.filter((row) => row.querySelector('th')?.textContent === 'open_session');
  expect(changed).toHaveLength(1);
  expect(changed[0].textContent).toContain(profile.rules.open_session.decision);
  expect(changed[0].textContent).toContain(next);
  if (profile.rules.open_session.when)
    expect(changed[0].textContent).toContain(profile.rules.open_session.when);
  expect(rows.some((row) => row.querySelector('th')?.textContent === 'read_screen')).toBe(false);
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('steps back review, editor, drawer, closed, then reports nothing left', async () => {
  const profile: Profile = {
    ...structuredClone(BUILT_IN_PROFILES[1]),
    id: 'p-custom',
    name: 'Custom',
    builtIn: false,
  };
  api.state.policy.profiles = [profile];
  api.reviewLocalPolicy.mockImplementation(
    async ({ profile: candidate }: { profile: Profile }) => ({
      ok: true,
      requiresNativeReview: false,
      profileDisplay: {
        before: profile,
        after: candidate,
        optedInPoints: [],
        affectedSessions: [],
        truncated: false,
      },
    }),
  );
  const registerBack = vi.fn();
  const back = () => (registerBack.mock.lastCall?.[0] as (() => boolean) | null)?.();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsRoles
        libraryHere
        onViewAgents={() => {}}
        serverConnected
        mcp={api as never}
        sessions={[]}
        registerBack={registerBack}
      />,
    ),
  );
  expect(back()).toBe(false);
  await selectRole(host, 'Custom');
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Edit')?.click(),
  );
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Review and save')?.click(),
  );
  expect(host.textContent).toContain('Review role changes');
  await act(async () => void back());
  expect(host.textContent).not.toContain('Review role changes');
  expect(host.querySelector('.permissions-profile-editor')).toBeTruthy();
  await act(async () => void back());
  expect(host.querySelector('.permissions-profile-editor')).toBeNull();
  expect(host.querySelector('.permissions-drawer')).toBeTruthy();
  await act(async () => void back());
  expect(host.querySelector('.permissions-drawer')).toBeNull();
  expect(back()).toBe(false);
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('counts assignments per role and tags the role that new agents start with', async () => {
  const profile: Profile = {
    ...structuredClone(BUILT_IN_PROFILES[1]),
    id: 'p-custom',
    name: 'Custom',
    builtIn: false,
  };
  const assignment = { exceptions: [], onScreenOnly: false, applyNative: false };
  const policy = api.state.policy as Record<string, unknown>;
  policy.profiles = [profile];
  policy.assignments = [
    { point: { kind: 'default' }, assignment: { ...assignment, profileId: 'p-custom' } },
    { point: { kind: 'cli', cli: 'claude' }, assignment: { ...assignment, profileId: 'worker' } },
  ];
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsRoles
        libraryHere
        onViewAgents={() => {}}
        serverConnected
        mcp={api as never}
        sessions={[]}
        registerBack={() => {}}
      />,
    ),
  );
  const row = (name: string) =>
    [...host.querySelectorAll('tbody tr')].find((tr) =>
      tr.querySelector('th')?.textContent?.startsWith(name),
    );
  expect(row('Custom')?.querySelectorAll('td')[1]?.textContent).toBe('1 agent');
  expect(row('Custom')?.textContent).toContain('New agents start here');
  expect(row('Worker')?.querySelectorAll('td')[1]?.textContent).toBe('1 agent');
  expect(row('Worker')?.textContent).not.toContain('New agents start here');
  await act(async () => root.unmount());
  policy.profiles = [];
  policy.assignments = [];
});

const customRole = (): Profile => ({
  ...structuredClone(BUILT_IN_PROFILES[1]),
  id: 'p-custom',
  name: 'Custom',
  builtIn: false,
});

async function mountRoles(portableToken?: string) {
  const mcp = { ...api, portableToken };
  const registerBack = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = () =>
    act(async () =>
      root.render(
        <PermissionsRoles
          libraryHere
          onViewAgents={() => {}}
          serverConnected
          mcp={mcp as never}
          sessions={[]}
          registerBack={registerBack}
        />,
      ),
    );
  await render();
  const back = () => (registerBack.mock.lastCall?.[0] as (() => boolean) | null)?.();
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    );
    expect(button).toBeTruthy();
    await act(async () => button?.click());
  };
  return { host, root, back, click, render };
}

const reviewOf =
  (before: Profile | null) =>
  async ({ profile }: { profile: Profile }) => ({
    ok: true as const,
    requiresNativeReview: false,
    profileDisplay: {
      before,
      after: profile,
      optedInPoints: [],
      affectedSessions: [],
      truncated: false,
    },
  });

it('has nothing left to step back from after the selected role is deleted', async () => {
  api.state.policy.profiles = [customRole()];
  api.reviewLocalPolicy.mockResolvedValue({ ok: true, requiresNativeReview: false });
  api.deleteProfile.mockImplementation(async () => {
    api.state.policy.profiles = [];
    return { ok: true };
  });
  const { host, root, back, click } = await mountRoles();
  await selectRole(host, 'Custom');
  await click('Delete');
  await click('Review deletion');
  await click('Confirm deletion');
  expect(host.querySelector('.permissions-drawer')).toBeNull();
  expect(back()).toBe(false);
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('selects the saved copy after a duplicate is saved, then steps back off it', async () => {
  api.state.policy.profiles = [customRole()];
  api.reviewLocalPolicy.mockImplementation(reviewOf(null));
  api.saveProfile.mockImplementation(async (candidate: Profile) => {
    api.state.policy.profiles = [...api.state.policy.profiles, candidate];
    return { ok: true };
  });
  const { host, root, back, click } = await mountRoles();
  await selectRole(host, 'Custom');
  await click('Duplicate');
  await click('Review and save');
  await click('Confirm and save');
  expect(host.querySelector('.permissions-drawer__title')?.textContent).toBe('Custom copy');
  expect(back()).toBe(true);
  await act(async () => void 0);
  expect(host.querySelector('.permissions-drawer')).toBeNull();
  expect(back()).toBe(false);
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('does not open the review once the editor was backed out of mid-request', async () => {
  const profile = customRole();
  api.state.policy.profiles = [profile];
  let resolve: (result: unknown) => void = () => {};
  api.reviewLocalPolicy.mockImplementation(() => new Promise<unknown>((r) => (resolve = r)));
  const { host, root, back, click } = await mountRoles();
  await selectRole(host, 'Custom');
  await click('Edit');
  await click('Review and save');
  await act(async () => void back());
  expect(host.querySelector('.permissions-profile-editor')).toBeNull();
  await act(async () =>
    resolve({
      ok: true,
      requiresNativeReview: false,
      profileDisplay: {
        before: profile,
        after: profile,
        optedInPoints: [],
        affectedSessions: [],
        truncated: false,
      },
    }),
  );
  expect(host.textContent).not.toContain('Review role changes');
  expect(host.querySelector('.permissions-profile-editor')).toBeNull();
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('steps back a reviewed deletion, then the deletion, then the drawer', async () => {
  api.state.policy.profiles = [customRole()];
  api.reviewLocalPolicy.mockResolvedValue({ ok: true, requiresNativeReview: false });
  const { host, root, back, click } = await mountRoles();
  await selectRole(host, 'Custom');
  await click('Delete');
  await click('Review deletion');
  expect(host.textContent).toContain('Before and after');
  await act(async () => void back());
  expect(host.textContent).not.toContain('Before and after');
  expect(host.querySelector('section[aria-label="Delete role"]')).toBeTruthy();
  await act(async () => void back());
  expect(host.querySelector('section[aria-label="Delete role"]')).toBeNull();
  expect(host.querySelector('.permissions-drawer')).toBeTruthy();
  expect(back()).toBe(true);
  await act(async () => void 0);
  expect(back()).toBe(false);
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('swallows Esc while a save is in flight and steps back once it settles', async () => {
  api.state.policy.profiles = [customRole()];
  api.reviewLocalPolicy.mockImplementation(reviewOf(customRole()));
  let settle: (result: PolicyEditResult) => void = () => {};
  api.saveProfile.mockImplementation(() => new Promise<PolicyEditResult>((r) => (settle = r)));
  const { host, root, back, click } = await mountRoles();
  await selectRole(host, 'Custom');
  await click('Edit');
  await click('Review and save');
  await click('Confirm and save');
  expect(back()).toBe(true);
  await act(async () => void 0);
  expect(host.textContent).toContain('Review role changes');
  await act(async () => settle({ ok: false, error: 'conflict' }));
  expect(host.textContent).toContain('Could not save role');
  await act(async () => void back());
  expect(host.textContent).not.toContain('Review role changes');
  expect(host.querySelector('.permissions-profile-editor')).toBeTruthy();
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('names every per-tool select after its tool', async () => {
  api.state.policy.profiles = [customRole()];
  const { host, root, click } = await mountRoles();
  await selectRole(host, 'Custom');
  await click('Edit');
  const row = host.querySelector('[aria-label="open_session decision"]')?.closest('.policyrow');
  const more = [...(row?.querySelectorAll('summary') ?? [])].find(
    (s) => s.textContent === 'More options',
  );
  await act(async () => more?.click());
  expect(host.querySelectorAll('[aria-label="open_session Screen condition"]')).toHaveLength(1);
  expect(host.querySelectorAll('[aria-label="open_session Move"]')).toHaveLength(1);
  expect(host.querySelectorAll('.selectfield[aria-label$="Screen condition"]')).toHaveLength(1);
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it('keeps focus in the side panel when Edit swaps the drawer for the editor', async () => {
  const profile: Profile = {
    ...structuredClone(BUILT_IN_PROFILES[1]),
    id: 'p-custom',
    name: 'Custom',
    builtIn: false,
  };
  api.state.policy.profiles = [profile];
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsRoles
        libraryHere
        onViewAgents={() => {}}
        serverConnected
        mcp={api as never}
        sessions={[]}
        registerBack={() => {}}
      />,
    ),
  );
  const row = [...host.querySelectorAll<HTMLElement>('tbody tr')].find((tr) =>
    tr.querySelector('th')?.textContent?.startsWith('Custom'),
  );
  await act(async () => {
    row?.focus();
    row?.click();
  });
  const edit = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Edit');
  await act(async () => {
    edit?.focus();
    edit?.click();
  });
  await act(async () => void 0);
  expect(document.activeElement?.textContent).toBe('Edit role · Custom');
  await act(async () => root.unmount());
});

it.each([
  ['Edit', 'Review and save', 'Confirm and save', 'saveProfile'],
  ['Delete', 'Review deletion', 'Confirm deletion', 'deleteProfile'],
] as const)(
  'keeps a linked-machine %s review valid after session rules change',
  async (action, review, confirmLabel, saveMethod) => {
    const profile = customRole();
    const portable = api.state.policy.editToken;
    api.state.policy.profiles = [profile];
    api.state.policy.editToken = JSON.stringify([portable, 'sessions-v1']);
    api.reviewLocalPolicy.mockImplementation(
      action === 'Edit'
        ? reviewOf(profile)
        : async () => ({ ok: true, requiresNativeReview: false }),
    );
    api[saveMethod].mockResolvedValue({ ok: true });
    const { host, root, click, render } = await mountRoles(portable);
    try {
      await selectRole(host, 'Custom');
      await click(action);
      await click(review);
      const confirmButton = () =>
        [...host.querySelectorAll('button')].find(
          (element) => element.textContent === confirmLabel,
        );
      expect(confirmButton()?.disabled).toBe(false);
      api.state.policy.editToken = JSON.stringify([portable, 'sessions-v2']);
      await render();
      expect(confirmButton()?.disabled).toBe(false);
      expect(host.textContent).not.toContain('Permissions changed');
      expect(api.reviewLocalPolicy).toHaveBeenCalledWith(expect.anything(), portable);
    } finally {
      await act(async () => root.unmount());
      api.state.policy.editToken = portable;
      api.state.policy.profiles = [];
    }
  },
);

it('keeps the role review open, without an error, when the save is canceled', async () => {
  const profile = customRole();
  api.state.policy.profiles = [profile];
  api.reviewLocalPolicy.mockImplementation(reviewOf(profile));
  api.saveProfile.mockResolvedValue({ ok: false, error: 'canceled' });
  const { host, root, click } = await mountRoles();
  await selectRole(host, 'Custom');
  for (const label of ['Edit', 'Review and save', 'Confirm and save']) await click(label);
  expect(api.saveProfile).toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toContain(
    'Confirm and save',
  );
  await act(async () => root.unmount());
  api.state.policy.profiles = [];
});

it.each([true, false])(
  'shows who reads this computer’s Library only for this computer: %s',
  async (here) => {
    const host = document.createElement('div');
    document.body.append(host);
    await act(async () =>
      createRoot(host).render(
        <PermissionsRoles
          libraryHere={here}
          onViewAgents={() => {}}
          serverConnected
          mcp={api as never}
          registerBack={() => {}}
          sessions={[]}
        />,
      ),
    );
    const column = () => [...host.querySelectorAll('thead th')].map((th) => th.textContent);
    const cells = () => host.querySelectorAll('tbody tr:first-child > *').length;
    expect(column().filter((name) => name === 'Library')).toHaveLength(here ? 2 : 1);
    expect(cells()).toBe(column().length);
    await selectRole(host, 'Worker');
    expect(host.querySelectorAll('.library-role-access')).toHaveLength(here ? 1 : 0);
  },
);

describe('a role of another machine', () => {
  const custom: Profile = {
    ...structuredClone(BUILT_IN_PROFILES[1]),
    id: 'p-custom',
    name: 'Custom',
    builtIn: false,
  };
  async function show({ here = false } = {}) {
    const onDirtyChange = vi.fn();
    api.state.policy.profiles = [custom];
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <PermissionsRoles
          libraryHere={false}
          machineName={here ? undefined : 'Studio'}
          sessionLabels={{ known: 'Checkout refactor' }}
          onDirtyChange={onDirtyChange}
          onViewAgents={() => {}}
          serverConnected
          mcp={api as never}
          registerBack={() => {}}
          sessions={[]}
        />,
      ),
    );
    const press = (label: string) =>
      act(async () =>
        [...host.querySelectorAll('button')].find((b) => b.textContent === label)?.click(),
      );
    const deny = () =>
      act(async () => {
        host
          .querySelector<HTMLElement>('[aria-label="open_session decision"] [data-seg="deny"]')
          ?.click();
      });
    await selectRole(host, 'Custom');
    return { host, root, press, deny, onDirtyChange };
  }
  afterEach(() => {
    api.state.policy.profiles = [];
    api.state.policy.assignments = [];
  });

  it('saves in one step: that machine asks about what is lost', async () => {
    api.saveProfile.mockResolvedValue({ ok: true });
    const { host, press, deny } = await show();
    await press('Edit');
    await deny();
    await press('Save');
    expect(api.reviewLocalPolicy).not.toHaveBeenCalled();
    expect(api.saveProfile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: 'p-custom',
        rules: expect.objectContaining({
          open_session: expect.objectContaining({ decision: 'deny' }),
        }),
      }),
      'v1',
    );
    expect(host.querySelector('.permissions-profile-editor')).toBeNull();
  });

  it.each([
    ['canceled', ''],
    ['no-answer', 'The machine didn’t answer. The role may have been saved.'],
    ['conflict', 'Permissions changed while you were editing. Reopen this role and try again.'],
  ])('keeps the edit after %s', async (error, message) => {
    api.saveProfile.mockResolvedValue({ ok: false, error });
    const { host, press, deny } = await show();
    await press('Edit');
    await deny();
    await press('Save');
    expect(host.querySelector('.permissions-profile-editor')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent ?? '').toBe(message);
  });

  it('says when there is an edit to lose, and when there isn’t any more', async () => {
    const { root, press, deny, onDirtyChange } = await show();
    await press('Edit');
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    await deny();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await press('Cancel');
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await press('Edit');
    await deny();
    await act(async () => root.unmount());
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('an edit that comes back from this computer’s review is still one to lose', async () => {
    api.reviewLocalPolicy.mockImplementation(async ({ profile }: { profile: Profile }) => ({
      ok: true,
      requiresNativeReview: false,
      profileDisplay: {
        before: custom,
        after: profile,
        optedInPoints: [],
        affectedSessions: [],
        truncated: false,
      },
    }));
    const { press, deny, onDirtyChange } = await show({ here: true });
    await press('Edit');
    await deny();
    await press('Review and save');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await press('Back');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await press('Cancel');
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('brings into view why a role wasn’t saved', async () => {
    const shown = vi.fn();
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      shown(this.textContent);
    });
    api.saveProfile.mockResolvedValue({ ok: false, error: 'no-answer' });
    const { press, deny } = await show();
    await press('Edit');
    await deny();
    await press('Save');
    expect(shown).toHaveBeenCalledWith(expect.stringContaining('may have been saved'));
  });

  it('names its sessions, and never by their id', async () => {
    api.state.policy.assignments = ['known', 'b1946ac9'].map((sessionId) => ({
      point: { kind: 'session', sessionId },
      assignment: { profileId: 'p-custom', exceptions: [], onScreenOnly: false },
    }));
    const { host, press } = await show();
    await press('Delete');
    expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Checkout refactor',
      'An agent on Studio',
    ]);
  });
});
