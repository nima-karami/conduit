/**
 * Playwright tests whether an element would receive a click BEFORE it moves the pointer. A person
 * does it the other way round, and the app counts on that: controls drawn on hover let clicks
 * through until the pointer is over their row (packages/workspace/workbench/hover-overlays.test.ts).
 * So while a click or hover waits, the pointer goes to the element if it is one of those. If its
 * arrival doesn't reveal the control, the click still fails, as a person's would.
 */
const ACTIONS = ['click', 'dblclick', 'hover', 'check', 'uncheck'];
const EVERY_MS = 100;
const patched = new WeakSet();

/** Where a hidden, click-through element is, or null for any other. Runs in the page. */
export function gatedCentre(found) {
  const el = found[0];
  if (!el || getComputedStyle(el).pointerEvents !== 'none') return null;
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  for (let at = el; at; at = at.parentElement)
    if (getComputedStyle(at).opacity === '0')
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  return null;
}

/** Every Locator and Page action goes through its Frame, so that is the one place. */
export function letPointerArrive(page) {
  const proto = Object.getPrototypeOf(page.mainFrame());
  if (patched.has(proto)) return;
  patched.add(proto);
  for (const name of ACTIONS) {
    const act = proto[name];
    proto[name] = async function arriving(selector, options) {
      let settled = false;
      const acting = act.call(this, selector, options).finally(() => {
        settled = true;
      });
      const follow = async () => {
        // A frame inside the page measures from its own corner; none holds such controls.
        if (options?.force || this.parentFrame()) return;
        while (!settled) {
          const at = await this.locator(selector).evaluateAll(gatedCentre);
          if (at && !settled) await this.page().mouse.move(at.x, at.y);
          await new Promise((next) => setTimeout(next, EVERY_MS));
        }
      };
      // The action itself says what went wrong, a closed page included.
      follow().catch(() => {});
      return acting;
    };
  }
}
