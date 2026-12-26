import { expect, it } from 'vitest';
import { extractActions, missingActions } from './action-parity.mjs';

it('records controls, menu factories, commands and bindings with source locations', () => {
  const entries = extractActions(
    'sessions/session-menu.tsx',
    `
 const a=<button onClick={save}>Save</button>;
 const b=<Row aria-label="History" onSelect={open}/>;
 const c=[{label:'Delete',onClick:remove},item('rename',M.rename)];
 const d={id:'cmd:show',title:'Show',group:'Commands',run:show};
 const e={id:'open',description:'Open',defaultCombo:'Mod+O'};
 `,
  );
  expect(entries.map((a) => a.kind)).toEqual([
    'control',
    'control',
    'menu',
    'menu',
    'palette',
    'shortcut',
  ]);
  expect(entries[0]).toMatchObject({ line: 2, label: 'Save' });
  expect(entries.at(-1)).toMatchObject({ id: 'open', binding: 'Mod+O' });
  expect(missingActions(entries, [...entries].reverse())).toEqual([]);
  expect(missingActions(entries, entries.slice(1))).toEqual([entries[0]]);
});
