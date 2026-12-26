import { expect, it } from 'vitest';
import { workerUrl } from './worker-url';

const found = (page: string) => new URL(workerUrl('scene.worker.js', page), page).href;

it('is at the root of the site from a page at any depth', () => {
  expect(found('https://cloud.example/invite/abc')).toBe('https://cloud.example/scene.worker.js');
  expect(found('http://127.0.0.1:6006/iframe.html?id=a--b')).toBe(
    'http://127.0.0.1:6006/scene.worker.js',
  );
});

it("is beside Desktop's page, which is a file", () => {
  expect(found('file:///opt/Conduit/resources/app.asar/out/index.html')).toBe(
    'file:///opt/Conduit/resources/app.asar/out/scene.worker.js',
  );
});
