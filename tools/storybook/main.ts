import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StorybookConfig } from '@storybook/react-vite';
import { bundleReport } from './plugins/bundle-report';
import { componentCatalogue } from './plugins/component-catalogue';
import { componentMarks } from './plugins/component-marks';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const appPackage = (name: string) => realpathSync(resolve(repo, 'node_modules', name));

// Storybook's own React alias wins over Vite's dedupe setting.
const config: StorybookConfig & { resolvedReact: { react: string; reactDom: string } } = {
  framework: '@storybook/react-vite',
  stories: ['./stories/**/*.stories.tsx'],
  addons: ['@storybook/addon-docs', '@storybook/addon-a11y'],
  staticDirs: ['./out/workers'],
  resolvedReact: { react: appPackage('react'), reactDom: appPackage('react-dom') },
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
  viteFinal: (config) => ({
    ...config,
    // Keep token values exact for the built-app comparison in checks/behavior.mjs.
    build: { ...config.build, cssMinify: false },
    server: {
      ...config.server,
      fs: { ...config.server?.fs, allow: [repo, appPackage('')] },
    },
    plugins: [
      ...(config.plugins ?? []),
      {
        name: 'monaco-dompurify',
        enforce: 'pre',
        resolveId(source, importer) {
          if (
            source === './dompurify/dompurify.js' &&
            /[\\/]monaco-editor[\\/]/.test(importer ?? '')
          ) {
            return this.resolve('dompurify', resolve(repo, 'package.json'));
          }
        },
      },
      bundleReport(repo),
      componentCatalogue(repo),
      componentMarks(repo),
    ],
  }),
};

export default config;
