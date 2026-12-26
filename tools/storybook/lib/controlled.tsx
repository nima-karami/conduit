import type { ComponentType, ReactElement } from 'react';
import { useArgs } from 'storybook/preview-api';

export function controlled<P extends object>(
  Component: ComponentType<P>,
  bind: { value: keyof P & string; onChange: keyof P & string },
): (args: P) => ReactElement {
  return function Controlled(args) {
    const [, updateArgs] = useArgs<P>();
    const callback = args[bind.onChange];
    const onChange = (value: P[typeof bind.value], ...rest: unknown[]) => {
      updateArgs({ [bind.value]: value } as Partial<P>);
      if (typeof callback === 'function') callback(value, ...rest);
    };
    return <Component {...args} {...{ [bind.onChange]: onChange }} />;
  };
}
