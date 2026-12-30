export async function openMessageFilter(page, name) {
  await page.getByRole('button', { name: 'Filter messages', exact: true }).click();
  const item = page.getByRole('menuitemcheckbox', { name: new RegExp(`^${name} \\(\\d+\\)$`) });
  await item.waitFor();
  return item;
}

export async function setMessageFilter(page, name, enabled) {
  const filter = await openMessageFilter(page, name);
  if ((await filter.getAttribute('aria-checked')) === String(enabled)) {
    await page.keyboard.press('Escape');
  } else {
    await filter.click();
  }
}
