import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { useSettings } from '../../../../packages/client/settings/settings';
import { liveTokens } from './live-tokens';

function TypeSpecimens() {
  const { settings } = useSettings();
  const [tokens, setTokens] = useState<ReturnType<typeof liveTokens>>([]);
  useEffect(() => {
    setTokens(
      liveTokens(['--']).filter(({ name }) =>
        /(?:^--font-|^--label-|-font(?:-|$)|-line-height$)/.test(name),
      ),
    );
  }, [settings]);

  return (
    <>
      {tokens
        .filter(
          ({ name, value }) => name.startsWith('--font-') && CSS.supports('font-family', value),
        )
        .map(({ name }) => (
          <section key={name}>
            <code>{name}</code>
            <p
              style={{
                fontFamily: `var(${name})`,
                fontSize: 'calc(var(--density-font) * var(--font-scale))',
                lineHeight: 'var(--density-line-height)',
              }}
            >
              Review the orchard release notes · ABC abc 0123456789
            </p>
          </section>
        ))}
      <dl>
        {tokens.map(({ name, value }) => (
          <div key={name}>
            <dt>
              <code>{name}</code>
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

const meta = { title: 'Foundations/Type', component: TypeSpecimens } satisfies Meta<
  typeof TypeSpecimens
>;
export default meta;
export const Specimens: StoryObj<typeof meta> = {};
