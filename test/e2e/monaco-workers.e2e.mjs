import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, fixtureMkdtemp, openSession, runScenario, showRightView } from './harness.mjs';

const files = [
  { name: 'index.html', language: 'html', contents: '<a href="./config.json">Config</a>' },
  { name: 'style.css', language: 'css', contents: 'a { color: ; }' },
  { name: 'config.json', language: 'json', contents: '{"port": }' },
];

runScenario('monaco-workers', async ({ app, page, log }) => {
  const visible = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((window) => window.isVisible()),
  );
  assert(!visible, 'expected the Electron window to stay hidden');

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
    await page.waitForFunction(
      ({ name, language }) =>
        window.monaco?.editor.getEditors().some((editor) => {
          const model = editor.getModel();
          return model?.uri.path.endsWith(`/${name}`) && model.getLanguageId() === language;
        }),
      { name, language },
      { timeout: 20000 },
    );
    log(`opened ${name} as ${language}`);
  }

  const diagnostics = await page.evaluate(async () => {
    const { editor, json } = window.monaco;
    const model = editor.getModels().find((model) => model.uri.path.endsWith('/config.json'));
    try {
      const getWorker = await json.getWorker();
      const worker = await getWorker(model.uri);
      return { markers: await worker.doValidation(model.uri.toString()) };
    } catch (error) {
      return { error: String(error) };
    }
  });

  assert(workerErrors.length === 0, `language worker console errors: ${workerErrors.join('\n')}`);
  assert(!diagnostics.error, `JSON validation failed: ${diagnostics.error}`);
  assert(diagnostics.markers.length > 0, 'expected a diagnostic for malformed JSON');
  log(`JSON worker diagnostic: ${diagnostics.markers[0].message}`);
});
