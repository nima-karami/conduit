/**
 * A machine's row in the New agent dialog. Its name is followed by how busy it is, and the Freest
 * machine row names a machine too.
 */
export const machineOption = (page, name) =>
  page.getByRole('menuitem', {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'),
  });
