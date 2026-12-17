import { components } from 'virtual:conduit-components';
import type { Meta, StoryObj } from '@storybook/react-vite';
import * as icons from '../../../webview/icons';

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
        .filter(({ file, exported }) => file === 'webview/icons.tsx' && exported)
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
  parameters: { coversFile: 'webview/icons.tsx' },
} satisfies Meta<typeof IconGallery>;
export default meta;
export const Gallery: StoryObj<typeof meta> = {};
