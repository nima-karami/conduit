/** Picks from the app's own select, a button named `field` that opens a menu. */
export async function pickOption(page, scope, field, label) {
  await scope.getByRole('button', { name: field, exact: true }).click();
  await page
    .locator('.ctxmenu__item')
    .filter({ has: page.getByText(label, { exact: true }) })
    .first()
    .click();
}
