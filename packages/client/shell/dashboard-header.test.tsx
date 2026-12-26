// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DashboardHeader } from './dashboard-header';
import type { SectionHeader } from './seams';

const header: SectionHeader = {
  title: 'Machines',
  back: () => {},
  sort: { value: 'name', options: [{ value: 'name', label: 'Name' }], pick: () => {} },
  menu: [{ label: 'Rename', onClick: () => {} }],
};

const render = (split: boolean) => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    <DashboardHeader header={header} start={null} split={split} />,
  );
  return host;
};

describe('DashboardHeader', () => {
  it('has a way up beside the title', () => {
    expect(render(true).querySelector('button')?.getAttribute('aria-label')).toBe('Back');
  });

  it('keeps what a split page draws quiet in the head, still reachable by keyboard', () => {
    const quiet = render(true).querySelector('.dash__extra');
    const buttons = [...(quiet?.querySelectorAll('button') ?? [])];
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.tabIndex === 0 && !button.hidden)).toBe(true);
  });

  it('leaves a whole page’s head as it was', () => {
    expect(render(false).querySelector('.dash__extra')).toBeNull();
  });
});
