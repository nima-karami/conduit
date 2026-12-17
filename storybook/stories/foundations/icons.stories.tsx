import type { Meta, StoryObj } from '@storybook/react-vite';
import * as icons from '../../../webview/icons';

const { SessionGlyph, ...chromeExports } = icons;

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
      {Object.entries(chromeExports)
        .filter(([name]) => name.startsWith('Icon'))
        .map(([name, Icon]) => {
          if (typeof Icon !== 'function') return null;
          return (
            <li key={name}>
              <Icon size={24} /> <code>{name}</code>
            </li>
          );
        })}
      <li>
        <SessionGlyph icon={{ type: 'kind', kind: 'terminal' }} size={24} />{' '}
        <code>SessionGlyph</code>
      </li>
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
