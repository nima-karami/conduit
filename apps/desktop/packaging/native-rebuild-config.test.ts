import { describe, expect, it } from 'vitest';
import pkg from '../../../package.json';
import packaging from './electron-builder.json';

describe('native rebuild configuration', () => {
  // CON-103: The tar 8 override breaks node-gyp's streamed header extraction.
  it('keeps native rebuilds disabled in packaging and package scripts', () => {
    expect(packaging.npmRebuild).toBe(false);
    for (const [name, command] of Object.entries(pkg.scripts)) {
      expect(command, name).not.toMatch(/\b(?:node-gyp|electron-rebuild|install-app-deps)\b/);
    }
  });
});
