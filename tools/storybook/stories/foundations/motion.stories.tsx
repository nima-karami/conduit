import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef, useState } from 'react';
import { Spinner } from '../../../../packages/client/components/spinner';
import { IconPlus } from '../../../../packages/client/icons';
import { useSettings } from '../../../../packages/client/settings/settings';

function MotionSamples() {
  const { settings } = useSettings();
  const button = useRef<HTMLButtonElement>(null);
  const working = useRef<HTMLSpanElement>(null);
  const [timing, setTiming] = useState({ transition: '', animation: '' });
  useEffect(() => {
    const spinner = working.current?.firstElementChild;
    if (button.current && spinner) {
      setTiming({
        transition: getComputedStyle(button.current).transition,
        animation: getComputedStyle(spinner).animation,
      });
    }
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
          <code>{timing.transition}</code>
        </div>
      </dd>
      <dt>Loading animation</dt>
      <dd>
        <span ref={working}>
          <Spinner />
        </span>
        <div>
          <code>{timing.animation}</code>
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
