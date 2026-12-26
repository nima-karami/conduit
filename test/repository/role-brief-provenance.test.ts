import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toolSchemas } from '../../apps/engine/conduit-mcp/tool-schemas';
import { isProductionSource } from '../helpers/production-source';

// AC11: the MCP surface never carries a role brief (docs/specs/archive/2026-10-26-conduit-role-brief.md §3.4).
const root = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isFile() && !isProductionSource(e.name)) return [];
    if (e.isDirectory()) return walk(rel);
    return /\.(ts|tsx)$/.test(e.name) ? [rel] : [];
  });
}

describe('role brief provenance', () => {
  it('MCP modules other than adapters.ts do not mention the role brief', () => {
    const files = [
      ...walk('apps/engine/conduit-mcp'),
      'apps/engine/mcp/endpoint.ts',
      ...walk('packages/workspace/conduit-mcp').filter((f) => !f.endsWith('/adapters.ts')),
    ];
    expect(files.length).toBeGreaterThan(2);
    for (const f of files) expect(read(f), f).not.toMatch(/role-brief/);
  });

  it('no MCP tool schema has a brief property', () => {
    expect(JSON.stringify(toolSchemas())).not.toContain('"brief"');
  });

  it('only the host and the session manager write a brief state, and no MCP file reads one', () => {
    const all = [
      ...walk('packages/workspace'),
      ...walk('apps/engine'),
      ...walk('packages/workspace/workbench'),
      ...walk('apps/desktop/main'),
      ...walk('apps/desktop/preload'),
      ...walk('packages/client'),
    ];
    const writers = all.filter((f) => read(f).includes('setBrief(')).sort();
    expect(writers).toEqual([
      'apps/engine/agents/role-brief-host.ts',
      'packages/workspace/sessions/session-manager.ts',
    ]);
    const mcp = all.filter(
      (f) => f.includes('/conduit-mcp/') || f.startsWith('apps/desktop/main/conduit-mcp-'),
    );
    expect(mcp.length).toBeGreaterThan(2);
    for (const f of mcp) expect(read(f), f).not.toMatch(/\.brief\b/);
  });

  it('the Engine domain is the only importer of role-brief-host', () => {
    const importers = [
      ...walk('packages/workspace'),
      ...walk('apps/engine'),
      ...walk('packages/workspace/workbench'),
      ...walk('apps/desktop/main'),
      ...walk('apps/desktop/preload'),
      ...walk('packages/client'),
    ].filter(
      (f) => /role-brief-host/.test(read(f)) && f !== 'apps/engine/agents/role-brief-host.ts',
    );
    expect(importers).toEqual(['apps/engine/domain/index.ts']);
  });
});
