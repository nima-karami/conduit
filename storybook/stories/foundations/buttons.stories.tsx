import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { liveStyleRules } from './live-tokens';

function buttonVariants() {
  const variants = new Set<string>();
  for (const { selectorText } of liveStyleRules()) {
    for (const match of selectorText.matchAll(/\.btn--([\w-]+)/g)) variants.add(match[1]);
  }
  return [
    ['Plain', ''],
    ...[...variants]
      .sort()
      .map((name) => [
        name === 'sm' ? 'Small' : name.charAt(0).toUpperCase() + name.slice(1),
        `btn--${name}`,
      ]),
  ];
}

function ButtonStyles({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
      {buttonVariants().map(([label, variant]) => (
        <button
          key={label}
          type="button"
          className={`btn ${variant}`}
          disabled={disabled}
          onClick={onClick}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const meta = {
  title: 'Foundations/Buttons',
  component: ButtonStyles,
  args: { disabled: false, onClick: fn() },
} satisfies Meta<typeof ButtonStyles>;
export default meta;
export const Interactive: StoryObj<typeof meta> = {};
export const Disabled: StoryObj<typeof meta> = { args: { disabled: true } };
