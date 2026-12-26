import type { PlacementConfirm, SpaceRuleChange } from '@conduit/workspace/placement';
import type { MoveAccessGain, ProjectMoveRefusal } from '@conduit/workspace/protocol';
import type { Viewers } from '../components/space-viewers';

const ruleLine = ({ tool, effect }: SpaceRuleChange, agent: string) => {
  const label = tool.replaceAll('_', ' ');
  return effect === 'allow_starts'
    ? `A rule allowing ${label} will apply to ${agent}.`
    : `A rule limiting ${label} will stop applying to ${agent}.`;
};

/** What the owner is told before others see `agent`, or before a rule gives it more. */
export function placementNews(
  gains: readonly MoveAccessGain[],
  rules: readonly SpaceRuleChange[],
  agent: string,
  space: string,
): { message: string; viewers?: Viewers } {
  const lines = new Set(rules.map((rule) => ruleLine(rule, agent)));
  const people = gains.map(({ linkId: id, name }) => ({ id, name }));
  return {
    message: [...lines].join('\n'),
    ...(people.length > 0 ? { viewers: { space, people } } : {}),
  };
}

export function placementPrompt(
  { gains, rules }: Extract<ProjectMoveRefusal, { reason: 'needs_confirmation' }>,
  agent: string,
  space: string,
) {
  const confirm: PlacementConfirm = {
    guests: gains.map(({ linkId }) => linkId),
    rules: rules.map(({ key }) => key),
  };
  const news = placementNews(gains, rules, agent, space);
  return {
    title: `Move to “${space}”?`,
    ...news,
    message: news.message || (news.viewers ? '' : 'Space access has changed.'),
    confirm,
  };
}
