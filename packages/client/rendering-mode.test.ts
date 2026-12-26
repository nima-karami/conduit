// @vitest-environment jsdom
import * as fs from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { markSoftwareRendering } from './rendering-mode';

/** A browser whose WebGL is `renderer`, and refuses a slow context when `caveat`. */
function browser(renderer: string | null, caveat = false) {
  const root = document.createElement('html');
  const gl = renderer && {
    RENDERER: 1,
    getExtension: (name: string) =>
      name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 2 } : null,
    getParameter: () => renderer,
  };
  const canvas = {
    getContext: (_kind: string, o?: { failIfMajorPerformanceCaveat?: boolean }) =>
      o?.failIfMajorPerformanceCaveat && caveat ? null : gl,
  };
  markSoftwareRendering({ documentElement: root, createElement: () => canvas } as never);
  return root.hasAttribute('data-software-rendering');
}

it('sees a machine that draws without a GPU', () => {
  expect(browser('ANGLE (NVIDIA GeForce GTX 1080)')).toBe(false);
  expect(browser('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)')).toBe(
    true,
  );
  expect(browser('llvmpipe (LLVM 17.0.6, 256 bits)')).toBe(true);
  expect(browser('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)')).toBe(true);
  expect(browser('a driver that hides its name', true)).toBe(true);
  expect(browser(null)).toBe(true);
});

// The design only dims what is behind a surface, and a blur is what a page drawn without a GPU
// cannot afford.
it('lets no surface blur what is behind it', () => {
  const css = fs.readFileSync(join(__dirname, 'styles.css'), 'utf8');
  expect(css).not.toMatch(/backdrop-filter/);
});
