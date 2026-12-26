import { split } from '@conduit/workspace/contracts/machine-id';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import type { SpaceRuleChange } from '@conduit/workspace/placement';
import type { MoveAccessGain } from '@conduit/workspace/protocol';
import type { Session } from '@conduit/workspace/types';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { ConfirmState } from '../components/confirm-dialog';
import { requestHost } from '../host-request';
import { placementNews } from '../new-session/placement-confirm';
import { pushToast } from '../overlays/toast-store';
import { useStableCallback } from '../use-stable-callback';
import { SIDEBAR_STR } from './sidebar-strings';

export type Withheld = Pick<Session, 'id' | 'name' | 'projectId'> & {
  withheld?: readonly MoveAccessGain[];
  withheldRules?: readonly SpaceRuleChange[];
  waitsIn?: SessionView['waitsIn'];
};
interface Group {
  space: SessionView['waitsIn'];
  sessions: Withheld[];
}
/** Sessions of a space can come one after another. They are one question. */
const SETTLE_MS = 1000;
const ANSWER_MS = 10_000;

function withheldGroups(sessions: readonly Withheld[]): Group[] {
  const groups = new Map<string | undefined, Group>();
  for (const session of sessions) {
    if (!session.withheld?.length && !session.withheldRules?.length) continue;
    const { waitsIn: space } = session;
    const group = groups.get(space?.space) ?? { space, sessions: [] };
    group.sessions.push(session);
    groups.set(space?.space, group);
  }
  return [...groups.values()];
}
/** Each thing the owner would agree to. Asked once, it isn't asked again by itself. */
const partsOf = ({ sessions }: Group) =>
  sessions.flatMap(({ id, waitsIn, withheld = [], withheldRules = [] }) =>
    [...withheld.map(({ linkId }) => linkId), ...withheldRules.map(({ key }) => key)].map((part) =>
      JSON.stringify([id, waitsIn?.space, part]),
    ),
  );

/** One question for everything that waits in one space. */
function withheldQuestion({ sessions, space: waitsIn }: Group) {
  const space = waitsIn?.name ?? '';
  const people = new Map(sessions.flatMap((s) => (s.withheld ?? []).map((p) => [p.linkId, p])));
  const rules = sessions.flatMap((s) => s.withheldRules ?? []);
  const what = sessions.length === 1 ? sessions[0].name : SIDEBAR_STR.agentCount(sessions.length);
  return {
    title: people.size > 0 ? SIDEBAR_STR.shareIn(what, space) : SIDEBAR_STR.applyRules(what),
    confirmLabel: people.size > 0 ? SIDEBAR_STR.share : SIDEBAR_STR.apply,
    ...placementNews([...people.values()], rules, what, space),
  };
}

async function agree({ sessions }: Group, askAgain: (id: string) => void) {
  const failed: string[] = [];
  // One after another, because each is written down before the next.
  for (const {
    id,
    name,
    projectId = null,
    waitsIn,
    withheld = [],
    withheldRules = [],
  } of sessions) {
    const reply = await requestHost(
      (requestId) => ({
        type: 'session:setProject',
        sessionId: id,
        // Another machine knows the space by its id in the Cloud.
        ...(split(id).machine && waitsIn
          ? { projectId: null, space: waitsIn.space }
          : { projectId }),
        requestId,
        confirmedGains: withheld.map(({ linkId }) => linkId),
        confirmedRules: withheldRules.map(({ key }) => key),
      }),
      ['session:opResult'],
      ANSWER_MS,
    );
    if (!reply?.ok && reply?.reason === 'needs_confirmation') askAgain(id);
    else if (!reply?.ok) failed.push(name);
  }
  if (failed.length > 0)
    pushToast({ message: SIDEBAR_STR.agreeFailed(failed.join(', ')), variant: 'error' });
}

/**
 * Asks about agents that their space's people don't see yet, once by itself and again from their sign. Not over another
 * dialog, and not while its machine can't reach the Cloud.
 */
export function useWithheld({
  sessions,
  showConfirm,
}: {
  sessions: readonly Withheld[];
  showConfirm(state: ConfirmState): void;
}): (session: string) => void {
  const asked = useRef(new Set<string>());
  const [revision, changed] = useReducer((value: number) => value + 1, 0);
  const groups = useMemo(() => withheldGroups(sessions), [sessions]);
  const ask = useCallback(
    (group: Group) => {
      for (const part of partsOf(group)) asked.current.add(part);
      showConfirm({
        ...withheldQuestion(group),
        // It comes by itself, so a key meant for something else must not agree.
        focusCancel: true,
        onConfirm: () =>
          void agree(group, (id) => {
            for (const part of asked.current)
              if (JSON.parse(part)[0] === id) asked.current.delete(part);
            changed();
          }),
      });
    },
    [showConfirm],
  );
  const find = () =>
    withheldGroups(sessions.filter(({ waitsIn }) => waitsIn?.reached !== false)).find((group) =>
      partsOf(group).some((part) => !asked.current.has(part)),
    );
  const askNews = useStableCallback(() => {
    const news = find();
    if (news) ask(news);
  });
  // The list of sessions is another one with every line an agent prints, so what waits is compared by its content.
  const news = find();
  const key = news ? JSON.stringify([revision, partsOf(news)]) : '';
  useEffect(() => {
    if (!key) return;
    const timer = setInterval(() => {
      if (document.querySelector('[aria-modal="true"]')) return;
      clearInterval(timer);
      askNews();
    }, SETTLE_MS);
    return () => clearInterval(timer);
  }, [key, askNews]);
  return useCallback(
    (session) => {
      const group = groups.find((one) => one.sessions.some(({ id }) => id === session));
      if (group) ask(group);
    },
    [groups, ask],
  );
}
