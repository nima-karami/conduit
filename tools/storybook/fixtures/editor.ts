import type { GroupView } from '../../../packages/client/editor/doc-groups';
import type { OpenDoc } from '../../../packages/client/editor/docs';
import { pickerRows } from '../../../packages/client/navigation/path-candidate-picker-model';
import type { ResolveRoot } from '../../../packages/workspace/files/path-link-roots';
import type { PathCandidate } from '../../../packages/workspace/files/path-resolve';
import type { FileContentDTO } from '../../../packages/workspace/protocol';
import { demoActiveSessionId, demoHome } from './base';
import { markdownDoc } from './viewers';

export const editorCode: FileContentDTO = {
  path: `${demoHome}/src/catalogue.ts`,
  language: 'typescript',
  binary: false,
  truncated: false,
  content: `type Harvest = { variety: string; crates: number };

export function recount(harvests: Harvest[]) {
  return harvests.reduce((total, harvest) => total + harvest.crates, 0);
}

export const latestHarvest = [
  { variety: 'Honeycrisp', crates: 24 },
  { variety: 'Northern Spy', crates: 16 },
];
`,
};

export const editorHtml: FileContentDTO = {
  ...editorCode,
  path: `${demoHome}/orchard/catalogue.html`,
  language: 'html',
  content: `<!doctype html>
<meta charset="utf-8">
<title>Orchard catalogue</title>
<style>
  body { font: 18px system-ui; background: #f6f0e4; color: #25382c; margin: 4rem; }
  main { max-width: 32rem; }
</style>
<main>
  <h1>Orchard catalogue</h1>
  <p>Fresh from the packing shed.</p>
  <ul><li>Honeycrisp · 24 crates</li><li>Northern Spy · 16 crates</li></ul>
</main>`,
};

export const editorWebUrl = 'https://example.com/orchard/catalogue';
export const editorDocs = [editorCode, markdownDoc].map(
  (file): OpenDoc => ({
    id: `file:${file.path}`,
    path: file.path,
    kind: 'file',
    title: file.path.split('/').at(-1) ?? file.path,
    sessionId: demoActiveSessionId,
  }),
);

export const editorGroup: GroupView = {
  group: 1,
  docs: [editorDocs[0]],
  activeDocId: editorDocs[0].id,
  previewIds: new Set(),
};

export const editorSecondGroup: GroupView = {
  group: 2,
  docs: [editorDocs[1]],
  activeDocId: editorDocs[1].id,
  previewIds: new Set(),
};

const roots: ResolveRoot[] = [
  { abs: demoHome, name: 'Compass', kind: 'home', userChosen: true, branch: 'main' },
  {
    abs: '/demo/compass-docs',
    name: 'Compass docs',
    kind: 'attached',
    userChosen: true,
    branch: 'main',
  },
];
const candidate = (rel: string, rootIdx: number): PathCandidate => ({
  absPath: `${roots[rootIdx].abs}/${rel}`,
  rootIdx,
  relToRoot: rel,
  repoRoot: roots[rootIdx].abs,
  relToRepo: rel,
  isDir: false,
  strength: 'exact-root',
});
export const editorPaths = pickerRows(
  [candidate('src/catalogue.ts', 0), candidate('samples/catalogue.ts', 1)],
  roots,
  0,
);
export const manyEditorPaths = pickerRows(
  [
    'orchard',
    'packing',
    'inventory',
    'harvest',
    'release',
    'archive',
    'drafts',
    'samples',
    'exports',
    'testing',
  ].map((folder) => candidate(`documentation/workspace-administration/${folder}/catalogue.ts`, 1)),
  roots,
  0,
);

export function editorHtmlHost(
  state:
    | 'ready'
    | 'loading'
    | 'missing'
    | 'too-large'
    | 'unreadable'
    | 'blocked'
    | 'unsupported'
    | 'network-blocked',
): import('../host/story-host').StoryHostSpec {
  return {
    on: {
      'html:canPreview'({ requestId }, emit) {
        if (state === 'loading') return;
        emit({
          type: 'html:canPreviewResult',
          requestId,
          result:
            state === 'ready' || state === 'network-blocked'
              ? { ok: true, url: 'conduit-preview://preview-fixture/orchard/catalogue.html' }
              : { ok: false, reason: state },
        });
      },
      'html:guestReady'({ guestId }, emit) {
        if (state === 'network-blocked') {
          emit({ type: 'html:networkBlocked', guestId, host: 'assets.example.com' });
        }
      },
    },
  };
}
