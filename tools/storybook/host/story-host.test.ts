import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

async function probe(contents: string) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  const child = spawnSync(process.execPath, ['--input-type=module'], {
    input: outputFiles[0].text,
    encoding: 'utf8',
  });
  expect(child.status, child.stderr).toBe(0);
}

it('delivers deferred replies and distinguishes story overrides from base reply requirements', async () => {
  await probe(`
        import assert from 'node:assert/strict';
        import { DEFAULT_SETTINGS } from './packages/workspace/settings';
        import { hostFaults, installStoryHost, setStoryHost } from './tools/storybook/host/story-host';
        import { baseHandlers } from './tools/storybook/host/base-handlers';

        globalThis.window = { Date };
        installStoryHost(DEFAULT_SETTINGS);
        assert.equal(await window.agentDeck.fileManagerIntegration(), null);
        const { post, subscribe } = window.agentDeck;
        const replies = [];
        post({ type: 'readDir', path: '/demo/compass' });
        subscribe((message) => replies.push(message));
        assert.deepEqual(replies, []);
        await Promise.resolve();
        assert.equal(replies.pop()?.type, 'dirEntries');

        setStoryHost({ on: {
          releaseNotesShown() {},
          readDir({ path }, emit) {
            setTimeout(() => emit({ type: 'dirEntries', path, entries: [] }), 20);
          },
          'review:loadNotes'() {},
        } });
        post({ type: 'releaseNotesShown', version: '0.1.0' });
        post({ type: 'readDir', path: '/demo/compass' });
        post({ type: 'review:loadNotes', root: '/demo/compass' });
        await new Promise((done) => setTimeout(done, 30));
        assert.equal(replies.pop()?.type, 'dirEntries');
        assert.deepEqual(hostFaults(), []);

        setStoryHost({});
        post({ type: 'updateSettings', settings: { ...DEFAULT_SETTINGS, density: 'compact' } });
        await Promise.resolve();
        assert.equal(replies.pop()?.settings.density, 'compact');
        baseHandlers.visible = ({ ids }, emit) => {
          emit({ type: 'repoDelta', sessionId: ids[0], full: true, repos: {} });
        };
        post({ type: 'searchFiles', sessionId: 'lead', root: '/demo/compass', query: '' });
        await Promise.resolve();
        assert.deepEqual(replies.pop(), { type: 'searchResults', root: '/demo/compass', results: [] });
        post({ type: 'visible', ids: ['lead', 'helper'] });
        post({ type: 'readFile', path: '/demo/compass/README.md' });
        await Promise.resolve();
        assert.deepEqual(hostFaults(), [
          { kind: 'message', name: 'readFile' },
          { kind: 'message', name: 'visible (no reply)' },
        ]);
  `);
});

it('answers editor change markers when the preview file is outside a repository', async () => {
  await probe(`
    import assert from 'node:assert/strict';
    import { DEFAULT_SETTINGS } from './packages/workspace/settings';
    import { hostFaults, installStoryHost } from './tools/storybook/host/story-host';

    globalThis.window = { Date };
    installStoryHost(DEFAULT_SETTINGS);
    const { post, subscribe } = window.agentDeck;
    const replies = [];
    subscribe((message) => replies.push(message));
    const path = '/demo/orchard/README.md';
    post({ type: 'git:headBlob', requestId: 14, path });
    await Promise.resolve();
    assert.deepEqual(replies, [{
      type: 'git:headBlobResult',
      requestId: 14,
      path,
      headSha: null,
      text: null,
      reason: 'notRepo',
    }]);
    assert.deepEqual(hostFaults(), []);
  `);
});

it('waits for active finite animations and ignores infinite ones', async () => {
  await probe(`
    import assert from 'node:assert/strict';
    import { markStoryReady } from './tools/storybook/lib/story-frame';

    let finish;
    const finite = {
      playState: 'running',
      playbackRate: 1,
      effect: { getComputedTiming: () => ({ endTime: 120 }) },
      finished: new Promise((resolve) => { finish = resolve; }),
    };
    let waitedForInfinite = false;
    const infinite = {
      playState: 'running',
      playbackRate: 1,
      effect: { getComputedTiming: () => ({ endTime: Infinity }) },
      get finished() { waitedForInfinite = true; return Promise.resolve(); },
    };
    globalThis.document = {
      documentElement: { dataset: {} },
      getAnimations: () => [finite, infinite],
    };
    globalThis.requestAnimationFrame = (callback) => setImmediate(callback);

    const done = markStoryReady(new AbortController().signal);
    for (let turn = 0; turn < 4; turn++) await new Promise(setImmediate);
    assert.equal(document.documentElement.dataset.storyReady, undefined);
    finite.playState = 'finished';
    finish();
    await done;
    assert.equal(document.documentElement.dataset.storyReady, 'true');
    assert.equal(waitedForInfinite, false);
  `);
});
