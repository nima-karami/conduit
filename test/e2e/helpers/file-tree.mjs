export const fileRowByName = (page, name) =>
  page.locator('.filerow', { has: page.getByText(name, { exact: true }) });

/** Scroll the Files scroller until the named row mounts (the tree is windowed). */
export async function scrollToRow(page, name) {
  // The tree re-windows after the scroll event, so a scroller already at its end is not stuck: the
  // row is still coming. The only end condition is the row being mounted.
  await page
    .waitForFunction(
      ({ sel, row }) => {
        const mounted = Array.from(document.querySelectorAll('.filerow__name')).some(
          (n) => n.textContent === row,
        );
        if (mounted) return true;
        const sc = document.querySelector(sel);
        if (sc) sc.scrollTop += sc.clientHeight / 2;
        return false;
      },
      { sel: '.rightpane__scroll--files', row: name },
      { polling: 'raf', timeout: 15000 },
    )
    .catch((error) => {
      if (error.name !== 'TimeoutError') throw error;
      throw new Error(`Files row ${name} never mounted while scrolling the tree`, {
        cause: error,
      });
    });
  const row = fileRowByName(page, name).first();
  await row.scrollIntoViewIfNeeded();
  return row;
}

export async function rendererSourceRow(page, name) {
  for (const folder of ['packages', 'client']) {
    await fileRowByName(page, folder).first().click();
  }
  return scrollToRow(page, name);
}
