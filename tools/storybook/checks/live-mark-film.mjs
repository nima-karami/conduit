import assert from 'node:assert/strict';
import { open } from './signed-in-app.mjs';

const REELS = 4;

/** Claude Code's and Codex's marks, working and waiting, as the browser itself plays their films. */
async function openFilms(page, origin) {
  // The other checks ask for less motion, and then there is no film.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page, origin, 'primitives-livemark--all-programs-and-states', 1440, 'on');
  const films = page.locator('.live-mark__film > i');
  await films.nth(REELS - 1).waitFor({ state: 'attached' });
  assert.equal(await films.count(), REELS);
  return films;
}

async function wholePictures(page, origin) {
  const films = await openFilms(page, origin);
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

/** What a list does to the rows that another one moves past. */
async function putBack(page, origin) {
  const films = await openFilms(page, origin);
  // At one moment a loop could be back where it began, and a film that starts over look right.
  for (const wait of [700, 1100, 1700]) {
    await page.waitForTimeout(wait);
    const jumps = await films.evaluateAll(async (sheets) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const shown = () =>
        sheets.map((sheet) => {
          const cell = sheet.parentElement.offsetWidth;
          const cols = sheet.offsetWidth / cell;
          const pictures = cols * (sheet.offsetHeight / cell);
          const { e: x, f: y } = new DOMMatrix(getComputedStyle(sheet).transform);
          const { effect } = sheet.getAnimations()[0];
          const played = effect.getKeyframes().filter(({ easing }) => easing === `steps(${cols})`);
          return {
            picture: (-y / cell) * cols - x / cell,
            pictures,
            each: effect.getTiming().duration / (played.length * cols),
          };
        });
      await frame();
      const before = shown();
      const from = document.timeline.currentTime;
      for (const sheet of sheets) {
        const mark = sheet.closest('.live-mark');
        mark.parentNode.insertBefore(mark, mark.nextSibling);
      }
      await frame();
      await frame();
      const passed = document.timeline.currentTime - from;
      return shown().map(({ picture, pictures, each }, i) => {
        const by = (picture - before[i].picture - passed / each) % pictures;
        const ahead = (by + pictures) % pictures;
        return Math.min(ahead, pictures - ahead);
      });
    });
    assert.equal(jumps.length, REELS);
    // Which picture is due is known to one picture: a frame falls anywhere within one.
    assert.ok(
      jumps.every((jump) => jump <= 1.001),
      `Jumped by pictures: ${jumps.map((jump) => jump.toFixed(1))}`,
    );
  }
}

/** A page that stays mounted out of sight, as Dashboard's do. */
async function notRendered(page, origin) {
  const films = await openFilms(page, origin);
  const running = () =>
    films.evaluateAll((sheets) =>
      sheets.map((sheet) => {
        const [film] = sheet.getAnimations();
        return { state: film?.playState, startTime: film?.startTime };
      }),
    );
  const all = (state) =>
    page.waitForFunction(
      ([selector, wanted]) =>
        [...document.querySelectorAll(selector)].every(
          (sheet) => sheet.getAnimations()[0]?.playState === wanted,
        ),
      ['.live-mark__film > i', state],
    );
  const before = await running();
  const display = (value) =>
    page.evaluate((to) => {
      document.body.style.display = to;
    }, value);
  await display('none');
  await all('paused');
  await page.waitForTimeout(500);
  await display('');
  await all('running');
  assert.deepEqual(await running(), before);
}

export const liveMarkChecks = [
  ['a moving mark always shows one whole picture', wholePictures],
  ['a mark that is put back into the page goes on where it was', putBack],
  ['a mark that is not rendered rests, and comes back on time', notRendered],
];
