import type { Meta, StoryObj } from '@storybook/react-vite';
import { describe } from '../../../../apps/engine/cli/status';

const origin = 'https://conduit.example.com';
const code = 'KDRT-7PWN';
const verifyUrl = `${origin}/join/${code}`;
const waiting = describe({ state: 'waiting', code, verifyUrl, expiresAt: 0 });
const connected = describe({ state: 'connected', machine: 'workstation', person: 'Alex', origin });
const prompt = (
  <>
    <span style={{ color: '#8997ae' }}>alex@workstation</span> ${' '}
  </>
);

const meta = {
  title: 'Pages/Installer',
  parameters: { layout: 'fullscreen' },
  render: () => (
    <div
      style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', background: '#131419' }}
    >
      <pre
        style={{
          margin: 0,
          boxSizing: 'border-box',
          width: 'min(1000px, 94vw)',
          padding: '36px 40px',
          background: '#060606',
          color: '#e3eaf8',
          borderRadius: 16,
          border: '1px solid #27272a',
          font: '17px/1.6 monospace',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {prompt}curl -fsSL {origin}/install | sh{'\n\n'}
        {waiting.split(/(https:\/\/\S+|KDRT-7PWN)/).map((text) =>
          text === verifyUrl || text === code ? (
            <strong key={text} style={{ color: '#ffc164' }}>
              {text}
            </strong>
          ) : (
            text
          ),
        )}
        {'\n\n'}
        {connected}
        {'\n\n'}
        {prompt}
      </pre>
    </div>
  ),
} satisfies Meta;
export default meta;
export const Connected: StoryObj<typeof meta> = {};
