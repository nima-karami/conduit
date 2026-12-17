import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { useSettings } from '../../../webview/settings';
import { liveTokens } from './live-tokens';

function ColourSwatches() {
  const { settings } = useSettings();
  const [tokens, setTokens] = useState<ReturnType<typeof liveTokens>>([]);
  useEffect(() => {
    setTokens(
      liveTokens([
        '--bg',
        '--panel',
        '--raise',
        '--text',
        '--border',
        '--accent',
        '--on-accent',
        '--green',
        '--amber',
        '--red',
        '--blue',
        '--violet',
        '--success',
        '--danger',
        '--code-base',
        '--scrollbar-thumb',
        '--state-',
        '--syn-',
        '--mark-',
        '--timer-',
      ]).filter(({ value }) => CSS.supports('color', value)),
    );
  }, [settings]);
  return (
    <ul
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(15rem, 1fr))',
        gap: '1rem',
        padding: 0,
        listStyle: 'none',
      }}
    >
      {tokens.map(({ name, value }) => (
        <li key={name} style={{ overflowWrap: 'anywhere' }}>
          <div
            style={{ backgroundColor: value, height: '2rem', border: '1px solid var(--border)' }}
          />
          <code>{name}</code>
          <div>{value}</div>
        </li>
      ))}
    </ul>
  );
}

const meta = { title: 'Foundations/Colours', component: ColourSwatches } satisfies Meta<
  typeof ColourSwatches
>;
export default meta;
export const Palette: StoryObj<typeof meta> = {};
