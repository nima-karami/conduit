export async function auditAppearancePicker(page) {
  const viewport = page.viewportSize();
  const findings = [];
  try {
    for (const [width, scale] of [
      [1440, 1],
      [760, 2],
    ]) {
      await page.setViewportSize({ width, height: viewport.height });
      const problems = await page.evaluate(async (scale) => {
        const root = document.documentElement;
        const saved = root.style.getPropertyValue('--font-scale');
        root.style.setProperty('--font-scale', String(scale));
        try {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const pane = document.querySelector('.settings__pane[data-tab="appearance"]');
          const group = pane?.querySelector('[role="radiogroup"][aria-label="Background"]');
          if (!group) return ['Appearance background picker is missing'];
          const bounds = pane.getBoundingClientRect();
          const tiles = [...group.querySelectorAll('[role="radio"]')];
          if (tiles.length < 2) return ['Appearance background picker has too few choices'];
          const first = tiles[0].getBoundingClientRect();
          const tileProblems = tiles.flatMap((tile) => {
            const rect = tile.getBoundingClientRect();
            const problems = [];
            if (rect.left < bounds.left || rect.right > bounds.right)
              problems.push(`${tile.ariaLabel} extends beyond the Appearance pane`);
            if (rect.width !== first.width || rect.height !== first.height)
              problems.push(`${tile.ariaLabel} has a different tile size`);
            return problems;
          });
          const title = group.closest('[data-setting="Background"]')?.querySelector('.set__title');
          if (title) {
            const text = document.createRange();
            text.selectNodeContents(title);
            const label = text.getBoundingClientRect();
            if (
              label.left < first.right &&
              label.right > first.left &&
              label.top < first.bottom &&
              label.bottom > first.top
            ) {
              tileProblems.push('The Background label extends over the preview tiles');
            }
          }
          return tileProblems;
        } finally {
          if (saved) root.style.setProperty('--font-scale', saved);
          else root.style.removeProperty('--font-scale');
        }
      }, scale);
      findings.push(
        ...problems.map((problem) => `${problem} at ${width}px and ${scale * 100}% text`),
      );
    }
  } finally {
    await page.setViewportSize(viewport);
  }
  return findings;
}
