import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';

const variants = [
  ['Plain', ''],
  ['Primary', 'btn--primary'],
  ['Ghost', 'btn--ghost'],
  ['Danger', 'btn--danger'],
  ['Warn', 'btn--warn'],
  ['Small', 'btn--sm'],
];

function ButtonStyles({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
      {variants.map(([label, variant]) => (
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
