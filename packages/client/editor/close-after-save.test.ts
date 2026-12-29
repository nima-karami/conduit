import { expect, it, vi } from 'vitest';
import { closeAfterSave } from './close-after-save';

it.each([
  ['closes once everything is saved', true, false, 'close'],
  ['asks again when something was typed during the save', true, true, 'askAgain'],
  ['stays when the save failed', false, true, 'stay'],
] as const)('%s', async (_, saved, typed, does) => {
  const save = Promise.withResolvers<boolean>();
  let unsaved = false;
  const tab = { unsaved: () => unsaved, close: vi.fn(), askAgain: vi.fn(), stay: vi.fn() };
  const done = closeAfterSave({ save: () => save.promise }, tab);
  unsaved = typed;
  save.resolve(saved);
  await done;
  for (const name of ['close', 'askAgain', 'stay'] as const)
    expect(tab[name]).toHaveBeenCalledTimes(name === does ? 1 : 0);
});
