import { describe, expect, it } from 'vitest';
import { isNetworkInput, selectImpact } from './test-impact.mjs';

const icon = 'packages/client/icons.tsx';
const iconSuite = 'packages/client/icons.test.ts';
const iconStory = 'tools/storybook/stories/foundations/icons.stories.tsx';
const traySuite = 'test/integration/engine/tray-helper-process.test.ts';
const trayFixture = 'test/fixtures/tray-protocol/init.json';
const shimFixture = 'test/fixtures/contracts/shim-hello.json';
const shimSuite = 'test/integration/engine/conduit-mcp-shim.test.ts';
const sharedCount = 'packages/ui/count.ts';
const webSuite = 'apps/web/preview.test.ts';
const countSuite = 'packages/ui/plural.test.ts';
const tracked = [
  'README.md',
  'test/fixtures/claude-hooks/README.md',
  'package-lock.json',
  icon,
  iconSuite,
  iconStory,
  traySuite,
  trayFixture,
  shimFixture,
  shimSuite,
  sharedCount,
  webSuite,
  countSuite,
  'apps/web/preview.ts',
];

const changed = (...files: string[]) =>
  selectImpact({ files, tracked, focus: false, base: 'base' });
const focus = (...files: string[]) => selectImpact({ files, tracked, focus: true });

describe('test impact selection', () => {
  it('runs an exact test focus and rejects an unmapped focus', () => {
    expect(focus(iconSuite)).toMatchObject({ suites: [iconSuite], stories: [], full: false });
    expect(() => focus('typo')).toThrow(/No tracked path/);
  });

  it('selects direct source consumers and merges expanded focus paths', () => {
    expect(focus('packages/client/icons.ts', trayFixture)).toMatchObject({
      suites: [iconSuite, traySuite],
      stories: [iconStory],
      full: false,
    });
  });

  it('unions transitive imports, explicit boundary rules, and literal fixture consumers', () => {
    expect(changed(icon, sharedCount, trayFixture, shimFixture)).toMatchObject({
      suites: [iconSuite, countSuite, shimSuite, traySuite],
      stories: [iconStory],
      full: false,
    });
  });

  it('widens for deleted and unknown inputs or global build and lockfile changes', () => {
    expect(changed('packages/client/old-icons.tsx', icon)).toMatchObject({
      full: true,
      reasons: [expect.stringContaining('previous consumers at base')],
    });
    expect(changed('package-lock.json')).toMatchObject({
      full: true,
      reasons: [expect.stringContaining('shared build or selection inputs')],
    });
    expect(
      selectImpact({
        files: ['packages/client/data.json'],
        tracked: [...tracked, 'packages/client/data.json'],
        focus: false,
      }),
    ).toMatchObject({ full: true });
  });

  it('classifies the network boundary for both local selection and hosted lanes', () => {
    const routing = 'apps/engine/conduit-mcp/remote-routing.ts';
    expect(
      [
        routing,
        'apps/engine/conduit-mcp/requests/request-service.ts',
        'apps/engine/compose.ts',
        'tools/deployment/network-example.mjs',
        'apps/web/main.tsx',
      ].every(isNetworkInput),
    ).toBe(true);
    expect(isNetworkInput(icon)).toBe(false);
    expect(
      selectImpact({
        files: [routing],
        tracked: [...tracked, routing],
        focus: false,
      }),
    ).toMatchObject({ suites: [webSuite], full: false });
  });

  it('leaves unrelated documentation without a runtime test selection', () => {
    expect(changed('README.md')).toMatchObject({ suites: [], stories: [], full: false });
  });
});
