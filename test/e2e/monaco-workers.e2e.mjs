import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, fixtureMkdtemp, openSession, runScenario, showRightView } from './harness.mjs';

const files = [
  { name: 'index.html', language: 'html', contents: '<a href="./config.json">Config</a>' },
  { name: 'style.css', language: 'css', contents: 'a { color: ; }' },
  { name: 'config.json', language: 'json', contents: '{"port": }' },
];

runScenario('monaco-workers', async ({ page, log }) => {
  const workerErrors = [];
  page.on('console', (message) => {
    const text = message.text();
    if (/Missing requestHandler|could not create web worker|worker.*(?:failed|error)/i.test(text)) {
      workerErrors.push(text);
    }
  });

  const dir = fixtureMkdtemp('conduit-monaco-workers-');
  for (const { name, contents } of files) writeFileSync(join(dir, name), contents);
  await openSession(page, { path: dir });
  await showRightView(page, 'files');

  for (const { name, language } of files) {
    const row = page.locator('.filerow').filter({ has: page.getByText(name, { exact: true }) });
    await row.click();
    if (language === 'html') {
      await page.locator('.viewer__toggle', { hasText: 'View source' }).click();
    }
    const feature = await page.waitForFunction(
      ({ name, language }) => {
        const monaco = window.monaco;
        const model = monaco?.editor
          .getEditors()
          .map((editor) => editor.getModel())
          .find((model) => model?.uri.path.endsWith(`/${name}`));
        if (model?.getLanguageId() !== language) return null;
        if (language === 'html') {
          const link = model
            .getAllDecorations()
            .find(
              ({ options, range }) =>
                options.inlineClassName === 'detected-link' &&
                model.getValueInRange(range) === './config.json',
            );
          return link && 'recognized ./config.json as a link';
        }
        const markers = monaco.editor.getModelMarkers({ resource: model.uri, owner: language });
        return markers.find((marker) => marker.severity === monaco.MarkerSeverity.Error)?.message;
      },
      { name, language },
      { timeout: 20000 },
    );
    log(`${language} worker: ${await feature.jsonValue()}`);
  }

  assert(workerErrors.length === 0, `language worker console errors: ${workerErrors.join('\n')}`);
});
