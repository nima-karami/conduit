import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef, useState } from 'react';
import { AgentMark } from '../../../webview/components/session-card';
import { IconPlus } from '../../../webview/icons';
import { useSettings } from '../../../webview/settings';

function MotionSamples() {
  const { settings } = useSettings();
  const button = useRef<HTMLButtonElement>(null);
  const working = useRef<HTMLSpanElement>(null);
  const [timing, setTiming] = useState({ transition: '', animation: '' });
  useEffect(() => {
    const spinner = working.current?.querySelector('svg');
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
      <dt>Working status animation</dt>
      <dd>
        <span ref={working}>
          <AgentMark state="working" />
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
