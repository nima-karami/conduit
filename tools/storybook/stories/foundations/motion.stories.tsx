import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef, useState } from 'react';
import { IconPlus } from '../../../../packages/client/icons';
import { useSettings } from '../../../../packages/client/settings/settings';

function MotionSamples() {
  const { settings } = useSettings();
  const button = useRef<HTMLButtonElement>(null);
  const [transition, setTransition] = useState('');
  useEffect(() => {
    if (button.current) setTransition(getComputedStyle(button.current).transition);
  }, [settings]);
  return (
    <dl>
      <dt>Icon button transition</dt>
      <dd>
        <button
          ref={button}
          type="button"
          className="iconbtn"
          title="New session"
          aria-label="New session"
        >
          <IconPlus />
        </button>
        <div>
          <code>{transition}</code>
        </div>
      </dd>
    </dl>
  );
}

const meta = { title: 'Foundations/Motion', component: MotionSamples } satisfies Meta<
  typeof MotionSamples
>;
export default meta;
export const Timing: StoryObj<typeof meta> = {};
