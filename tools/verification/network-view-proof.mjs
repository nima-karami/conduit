/** How every proof gets around the Dashboard, so a change of the page needs one edit. */
export async function showDashboard(page) {
  await page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name: 'Dashboard', exact: true })
    .click();
}

export const isPhone = (page) => page.viewportSize().width < 1024;
export async function showAgents(page) {
  // A phone opens on the agents and has no switch.
  if (isPhone(page)) return;
  await showDashboard(page);
  await page
    .getByRole('navigation', { name: 'Dashboard' })
    .getByRole('button', { name: /^Agents\b/ })
    .click();
}
export const agentRow = (page, label) =>
  page
    .getByRole('region', { name: 'Agents', exact: true })
    .locator('.agent-row')
    .filter({ hasText: label });
