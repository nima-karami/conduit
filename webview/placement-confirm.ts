import type { PlacementConfirm } from '../src/placement';
import type { ProjectMoveRefusal } from '../src/protocol';

export function placementPrompt(
  refusal: Extract<ProjectMoveRefusal, { reason: 'needs_confirmation' }>,
  agent: string,
  space: string,
): { title: string; lines: string[]; confirm: PlacementConfirm } {
  const { gains, rules } = refusal;
  const lines = rules.map(({ tool, effect }) => {
    const label = tool.replaceAll('_', ' ');
    return effect === 'allow_starts'
      ? `A rule allowing ${label} will apply to ${agent}.`
      : `A rule limiting ${label} will stop applying to ${agent}.`;
  });
  if (gains.length) {
    const guests = new Intl.ListFormat().format(gains.map(({ name }) => name));
    lines.unshift(`${guests} will be able to message it.`);
  }
  return {
    title: `Move to “${space}”?`,
    lines,
    confirm: { guests: gains.map(({ linkId }) => linkId), rules: rules.map(({ key }) => key) },
  };
}
