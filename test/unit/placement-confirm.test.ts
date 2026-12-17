import { describe, expect, it } from 'vitest';
import { placementPrompt } from '../../webview/placement-confirm';

describe('placement prompt', () => {
  const sam = { linkId: 'sam', name: 'Sam' };
  const jo = { linkId: 'jo', name: 'Jo' };
  const rule = { key: 'rule', tool: 'close_session', effect: 'limit_stops' } as const;

  it('names one guest', () => {
    expect(
      placementPrompt({ reason: 'needs_confirmation', gains: [sam], rules: [] }, 'Agent', 'Work'),
    ).toEqual({
      title: 'Move to “Work”?',
      lines: ['Sam will be able to message it.'],
      confirm: { guests: ['sam'], rules: [] },
    });
  });

  it('names both guests in one line', () => {
    expect(
      placementPrompt(
        { reason: 'needs_confirmation', gains: [sam, jo], rules: [] },
        'Agent',
        'Work',
      ),
    ).toMatchObject({
      lines: [`${new Intl.ListFormat().format(['Sam', 'Jo'])} will be able to message it.`],
      confirm: { guests: ['sam', 'jo'], rules: [] },
    });
  });

  it('names the affected tool with no guest line when only rules change', () => {
    expect(
      placementPrompt(
        { reason: 'needs_confirmation', gains: [], rules: [rule] },
        'Agent',
        'No space',
      ),
    ).toMatchObject({
      lines: ['A rule limiting close session will stop applying to Agent.'],
      confirm: { guests: [], rules: ['rule'] },
    });
  });

  it('shows guests and rules and preserves both confirmation lists', () => {
    expect(
      placementPrompt(
        {
          reason: 'needs_confirmation',
          gains: [sam],
          rules: [{ ...rule, effect: 'allow_starts' }],
        },
        'Agent',
        'Work',
      ),
    ).toMatchObject({
      lines: [
        'Sam will be able to message it.',
        'A rule allowing close session will apply to Agent.',
      ],
      confirm: { guests: ['sam'], rules: ['rule'] },
    });
  });
});
