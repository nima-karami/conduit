import { describe, expect, it } from 'vitest';
import { catalogue, componentsIn } from '../../storybook/checks/components.mjs';

describe('component catalogue', () => {
  it('finds functions, classes and memo components, and skips contexts and Provider aliases', () => {
    const source = `
      export function Button() { return <button />; }
      class Panel extends React.Component { render() { return <section />; } }
      export const Badge = memo(() => <b />);
      export const Label = React.forwardRef(() => <label />);
      export const AppContext = createContext(null);
      export const AppProvider = AppContext.Provider;
    `;
    expect(componentsIn(source, 'webview/example.tsx')).toEqual([
      {
        id: 'webview/example.tsx#Button',
        name: 'Button',
        file: 'webview/example.tsx',
        exported: true,
      },
      {
        id: 'webview/example.tsx#Panel',
        name: 'Panel',
        file: 'webview/example.tsx',
        exported: false,
      },
      {
        id: 'webview/example.tsx#Badge',
        name: 'Badge',
        file: 'webview/example.tsx',
        exported: true,
      },
      {
        id: 'webview/example.tsx#Label',
        name: 'Label',
        file: 'webview/example.tsx',
        exported: true,
      },
    ]);
  });

  it('finds components returned by a local factory', () => {
    const source = `
      function makeIcon() {
        const Icon = () => <svg />;
        return Icon;
      }
      export const Marker = makeIcon();
    `;
    expect(componentsIn(source, 'webview/icon.tsx').map(({ name }) => name)).toEqual(['Marker']);
  });

  it('finds renderer components, including the 49 exported icons', () => {
    const entries = catalogue(process.cwd());
    const names = entries.map(({ name }) => name);
    expect(names).toContain('Toggle');
    expect(names).toContain('SettingsProvider');
    expect(names).not.toContain('SidebarTreeProvider');
    expect(names).not.toContain('PlanDocContext');
    expect(
      entries.filter(({ file, exported }) => file === 'webview/icons.tsx' && exported),
    ).toHaveLength(49);
  });
});
