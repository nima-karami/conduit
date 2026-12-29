import assert from 'node:assert/strict';
import { open } from './signed-in-app.mjs';

const REELS = 4;

/** Claude Code's and Codex's marks, working and waiting, as the browser itself plays their films. */
async function wholePictures(page, origin) {
  // The other checks ask for less motion, and then there is no film.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page, origin, 'primitives-livemark--all-programs-and-states');
  const films = page.locator('.live-mark__film > i');
  await films.nth(REELS - 1).waitFor({ state: 'attached' });
  assert.equal(await films.count(), REELS);
  const seen = await films.evaluateAll((sheets) =>
    sheets.map((sheet) => {
      const cell = sheet.parentElement.offsetWidth;
      const cols = sheet.offsetWidth / cell;
      const rows = sheet.offsetHeight / cell;
      const [film] = sheet.getAnimations();
      film.pause();
      const { delay, duration } = film.effect.getTiming();
      const style = getComputedStyle(sheet);
      // A round holds several loops, and every row of each of them ends once.
      const ends = film.effect
        .getKeyframes()
        .filter(({ easing }) => easing === `steps(${cols})`).length;
      const wrong = [];
      let looked = 0;
      for (let row = 1; row <= ends; row++)
        for (let early = -20; early <= 200; early += 4) {
          // One round on, so that the end of a round is looked at from both sides.
          const at = (row / ends) * duration - early / 1000;
          film.currentTime = delay + duration + at;
          const { e: x, f: y } = new DOMMatrix(style.transform);
          const shown = (-y / cell) * cols - x / cell;
          const first = (row % rows) * cols;
          const last = ((row - 1) % rows) * cols + cols - 1;
          looked++;
          if (
            ![first, last].some((due) => Math.abs(due - shown) < 0.001) ||
            -x >= sheet.offsetWidth
          )
            wrong.push(`${sheet.parentElement.dataset.reel} at ${at.toFixed(3)} ms: ${x} ${y}`);
        }
      return { pictures: cols * rows, ends, looked, wrong: wrong.slice(0, 5) };
    }),
  );
  for (const { pictures, ends, looked, wrong } of seen) {
    assert.ok(pictures >= 80 && ends >= 8 && looked > ends, `Not a film: ${pictures}, ${ends}`);
    assert.deepEqual(wrong, []);
  }
}

export const liveMarkChecks = [['a moving mark always shows one whole picture', wholePictures]];
