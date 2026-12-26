import { describe, expect, it } from 'vitest';
import { placementPrompt } from './placement-confirm';

describe('placement prompt', () => {
  const sam = { linkId: 'sam', name: 'Sam' };
  const jo = { linkId: 'jo', name: 'Jo' };
  const rule = { key: 'rule', tool: 'close_session', effect: 'limit_stops' } as const;

  it('names one guest', () => {
    expect(
      placementPrompt({ reason: 'needs_confirmation', gains: [sam], rules: [] }, 'Agent', 'Work'),
    ).toEqual({
      title: 'Move to “Work”?',
      message: '',
      viewers: { space: 'Work', people: [{ id: 'sam', name: 'Sam' }] },
      confirm: { guests: ['sam'], rules: [] },
    });
  });

  it('names both people', () => {
    expect(
      placementPrompt(
        { reason: 'needs_confirmation', gains: [sam, jo], rules: [] },
        'Agent',
        'Work',
      ),
    ).toMatchObject({
      viewers: {
        space: 'Work',
        people: [
          { id: 'sam', name: 'Sam' },
          { id: 'jo', name: 'Jo' },
        ],
      },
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
      message: 'A rule limiting close session will stop applying to Agent.',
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
      message: 'A rule allowing close session will apply to Agent.',
      viewers: { space: 'Work', people: [{ id: 'sam', name: 'Sam' }] },
      confirm: { guests: ['sam'], rules: ['rule'] },
    });
  });
});
