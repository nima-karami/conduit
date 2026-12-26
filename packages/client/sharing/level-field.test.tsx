// @vitest-environment jsdom
import { level } from '@conduit/protocol/network/access';
import { expect, it } from 'vitest';
import { LevelField } from './level-field';
import { peopleHarness } from './testing';

const page = peopleHarness();

it('Tab reaches a level that can be given when the one chosen can’t', async () => {
  await page.show(
    <LevelField
      label="Up to"
      levels={level.options}
      value="control-start"
      onChange={() => {}}
      reason={(one) => (one === 'control-start' ? 'Too high' : null)}
    />,
  );
  expect(['View', 'Control', 'Start'].map((name) => page.need(name).tabIndex)).toEqual([0, -1, -1]);
});
