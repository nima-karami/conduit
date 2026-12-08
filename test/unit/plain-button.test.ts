import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '..', '..');

function lintButton(input: string) {
  const temp = mkdtempSync(join(tmpdir(), 'conduit-biome-'));
  const fixture = join(temp, 'plain-button-fixture.tsx');
  try {
    writeFileSync(fixture, input);
    return spawnSync(
      process.execPath,
      [
        join(root, 'node_modules', '@biomejs', 'biome', 'bin', 'biome'),
        'lint',
        '--colors=off',
        fixture,
      ],
      { cwd: root, encoding: 'utf8' },
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

it.each([
  [
    'New link title and details',
    '<button className="btn"><strong>{title}</strong><span>{details}</span></button>',
  ],
  ['two spans', '<button className="btn"><span>Title</span><span>Description</span></button>'],
  [
    'conditional siblings',
    '<button className="btn">{title && <span>{title}</span>}{details && <span>{details}</span>}</button>',
  ],
  [
    'a strong child paired with an icon',
    '<button className="btn"><IconCheck /><strong>{title}</strong></button>',
  ],
  ['block content', '<a className="primary btn"><div>Title</div></a>'],
  [
    'a list in a conditional class',
    '<button className={active ? "btn" : "other"}><ul><li>Option</li></ul></button>',
  ],
  ['a custom component', '<button className="btn"><ChoiceLabel /></button>'],
  [
    'block content in a label expression',
    `<button className={\`btn \${kind}\`}>{active && <section>Description</section>}</button>`,
  ],
])('rejects %s', (_name, fixture) => {
  const result = lintButton(fixture);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Use ChoiceRow (webview/components/choice-row.tsx)');
});

it.each([
  [
    'agent setup expander',
    '<button className="btn btn--sm agent-setup-expander"><IconChevron size={12} /><span>{name}</span></button>',
  ],
  [
    'architecture interface count',
    `<button className={\`btn arch__ifacesbtn\${panelOpen ? ' arch__ifacesbtn--on' : ''}\`}><IconGraph size={13} /> Interfaces{ifaceCount > 0 && <span className="arch__ifacesbadge">{ifaceCount}</span>}</button>`,
  ],
  [
    'missing home name',
    `<button className="btn session-stale__usehome">{asHomeSegments(candidateName).map((seg) => seg.kind === 'name' ? <span key="name" className="session-stale__usehome-name">{seg.text}</span> : seg.text)}</button>`,
  ],
  [
    'compact Review label',
    '<button className="btn review__send">{handoffLive ? <IconSparkle size={14} /> : <IconCopy size={14} />}<span className="review__sendlabel">{handoff.label}</span></button>',
  ],
  [
    'parent folder path',
    '<button className="btn trust-prompt__parent">Trust Parent Folder: <span className="trust-prompt__path">{trustPrompt.parent}</span></button>',
  ],
  ['plain text', '<button className="btn">Apply</button>'],
  [
    'icon and text expression',
    `<button className="btn btn--sm"><IconCheck />{busy ? 'Saving…' : 'Save'}</button>`,
  ],
  [
    'unrelated class',
    '<button className="btn-secondary"><span>Title</span><span>Description</span></button>',
  ],
])('accepts %s', (_name, fixture) => {
  const result = lintButton(fixture);
  expect(result.stderr).not.toContain('Use ChoiceRow');
  expect(result.status, result.stderr).toBe(0);
});
