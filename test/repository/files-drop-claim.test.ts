import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isProductionSource } from '../helpers/production-source';

// The guard stamps dropEffect 'none' on every Files dragover, so a Files drop target claims the
// drag only by setting its own dropEffect (os-drag-out spec §2.2). Every file with a dragover
// handler is listed here with how it satisfies that; a new one fails until someone checks it.
const AUDITED: Record<string, string> = {
  'packages/client/app.tsx': 'workbench capture claims only panel drags started by a move grip',
  'packages/client/editor/code-viewer.tsx':
    'claims a pending native Files drag in a writable editor',
  'packages/client/editor/doc-tabs.tsx': 'acts only on its own tab drag',
  'packages/client/editor/editor-groups.tsx':
    'drop zones mount only during a tab drag, act only on it',
  'packages/client/files/files-view.tsx': 'scroller sets dropEffect; + Add folder only stops it',
  'packages/client/files/folder-section.tsx': 'rows and sections set dropEffect',
  'packages/client/dashboard/agents/agent-groups.tsx': 'acts only on its own agent drag',
  'packages/client/dashboard/table/data-table.tsx':
    'claims only over a group that takes the table’s own row drag',
  'packages/client/dashboard/agents/agent-row.tsx': 'acts only on its own agent drag',
  'packages/client/dashboard/library/local-folders.tsx':
    'the collection list and editable tree set dropEffect copy on Files drags only',
  'packages/client/motion/drag-ghost.ts':
    'a passive document listener that only reads the pointer; claims nothing',
  'packages/client/messages/message-compose.tsx':
    'claims Files with copy while attachments can be added',
  'packages/client/sessions/project-group-header.tsx': 'sidebar handlers, own drags only',
  'packages/client/sessions/session-card.tsx':
    'delegates to the sidebar, which claims only an active local session drag',
  'packages/client/sessions/sidebar.tsx': 'acts only on its own card/group drags',
  'packages/client/terminal/terminal-pane.tsx': 'onPathDragOver sets dropEffect',
};

function filesWithDragOver(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && !isProductionSource(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesWithDragOver(p));
    else if (/\.tsx?$/.test(e.name) && /onDragOver|'dragover'/.test(fs.readFileSync(p, 'utf8')))
      out.push(path.relative(process.cwd(), p).split(path.sep).join('/'));
  }
  return out;
}

describe('Files drop targets claim the drag', () => {
  it('every dragover handler is audited against the claim rule', () => {
    const found = filesWithDragOver('packages/client').filter(
      (f) => f !== 'packages/client/drag-drop/unclaimed-drop-guard.ts',
    );
    expect(found.sort()).toEqual(Object.keys(AUDITED).sort());
  });
});
