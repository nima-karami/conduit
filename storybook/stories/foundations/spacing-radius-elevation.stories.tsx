import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { useSettings } from '../../../webview/settings';
import { liveTokens } from './live-tokens';

const groups = [
  { label: 'Spacing', prefixes: ['--density-', '--win-pad', '--gutter'] },
  { label: 'Radius', prefixes: ['--r-'] },
  { label: 'Elevation', prefixes: ['--elev-', '--glow-', '--accent-shadow'] },
];

function Dimensions() {
  const { settings } = useSettings();
  const [tokens, setTokens] = useState<ReturnType<typeof liveTokens>[]>([]);
  useEffect(() => {
    setTokens(groups.map(({ prefixes }) => liveTokens(prefixes)));
  }, [settings]);
  return groups.map(({ label }, index) => (
    <section key={label}>
      <h2>{label}</h2>
      <ul
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(16rem, 1fr))',
          gap: '1rem',
          padding: 0,
          listStyle: 'none',
        }}
      >
        {tokens[index]?.map(({ name, value }) => (
          <li key={name} style={{ overflowWrap: 'anywhere' }}>
            {label !== 'Spacing' && (
              <div
                style={{
                  background: 'var(--raise)',
                  border: '1px solid var(--border)',
                  height: '3rem',
                  borderRadius: label === 'Radius' ? value : undefined,
                  boxShadow: label === 'Elevation' ? value : undefined,
                }}
              />
            )}
            <code>{name}</code>
            <div>{value}</div>
          </li>
        ))}
      </ul>
    </section>
  ));
}

const meta = {
  title: 'Foundations/Spacing, radius and elevation',
  component: Dimensions,
} satisfies Meta<typeof Dimensions>;
export default meta;
export const Tokens: StoryObj<typeof meta> = {};
