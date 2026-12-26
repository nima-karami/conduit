import { components } from 'virtual:conduit-components';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import * as icons from '../../../../packages/client/icons';

const { SessionGlyph, ...chromeExports } = icons;
const glyphs = new Map(Object.entries(chromeExports));

function IconGallery() {
  return (
    <ul
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(10rem, 1fr))',
        gap: '1rem',
        padding: 0,
        listStyle: 'none',
      }}
    >
      {components
        .filter(({ file, exported }) => file === 'packages/client/icons.tsx' && exported)
        .map(({ name }) => {
          if (name === 'SessionGlyph') {
            return (
              <li key={name}>
                <SessionGlyph icon={{ type: 'kind', kind: 'terminal' }} size={24} />{' '}
                <code>{name}</code>
              </li>
            );
          }
          const Icon = glyphs.get(name);
          if (typeof Icon !== 'function') throw new Error(`No gallery renderer for ${name}`);
          return (
            <li key={name}>
              <Icon size={24} /> <code>{name}</code>
            </li>
          );
        })}
    </ul>
  );
}

const meta = {
  title: 'Foundations/Icons',
  component: IconGallery,
  parameters: { coversFile: 'packages/client/icons.tsx' },
} satisfies Meta<typeof IconGallery>;
export default meta;
export const Gallery: StoryObj<typeof meta> = {};

const sessionKinds = ['claude', 'opencode', 'cursor', 'agent', 'powershell'] as const;

export const SessionIdentities: StoryObj<typeof meta> = {
  render: () => (
    <ul>
      {sessionKinds.map((kind) => (
        <li key={kind}>
          <SessionGlyph icon={{ type: 'kind', kind }} size={24} /> {kind}
        </li>
      ))}
    </ul>
  ),
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      for (const kind of sessionKinds) {
        expect(canvasElement.querySelector(`.agent-mark--${kind}`)).toBeVisible();
      }
    });
  },
};
