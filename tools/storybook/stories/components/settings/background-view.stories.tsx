import type { Meta } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { BackgroundView } from '../../../../../packages/client/settings/background-view';
import { DEFAULT_SETTINGS } from '../../../../../packages/workspace/settings';

const meta = {
  title: 'Components/Settings/Background view',
  component: BackgroundView,
  parameters: { layout: 'fullscreen' },
  render: function Preview() {
    const frame = useRef<HTMLDivElement>(null);
    const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
    const [settings, setSettings] = useState(DEFAULT_SETTINGS);
    const [showing, setShowing] = useState(true);
    return (
      <>
        <div ref={frame}>
          <button ref={setTrigger} className="btn" type="button" onClick={() => setShowing(true)}>
            View background
          </button>
        </div>
        {trigger && showing && (
          <BackgroundView
            settings={settings}
            update={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
            frame={frame}
            trigger={trigger}
            returning={false}
            phone={false}
            onClose={() => {
              if (frame.current) frame.current.style.visibility = '';
              setShowing(false);
              trigger.focus();
            }}
            onReturned={() => setShowing(false)}
          />
        )}
      </>
    );
  },
} satisfies Meta<typeof BackgroundView>;
export default meta;

export const Open = { globals: { animations: 'off' } };
