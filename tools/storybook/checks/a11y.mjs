/** WCAG 2.2 A and AA, contrast included, on what a story drew. render.mjs runs it on every visit. */
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
// Each judges the page around a story, which here is Storybook's iframe.html and not the product's.
const pageRules = [
  'bypass',
  'document-title',
  'html-has-lang',
  'html-lang-valid',
  'meta-refresh',
  'meta-viewport',
];
// axe's own experimental rule: it reads a row's whole summary as the label the name must hold.
const unfinished = ['label-content-name-mismatch'];
/** Never the product's: Storybook's own elements, which are in every iframe.html. */
const excluded = ['.sb-wrapper', '#storybook-docs', '#storybook-highlights-root'];
// Code colours signed off below 4.5:1 as they are: docs/design-handoff/revamp/spec, the Conduit
// Token Contract. Only contrast is off, and only on Monaco's syntax spans and on line numbers (its and the diff's).
const signedOff = '.monaco-editor .view-line span, .monaco-editor .line-numbers, .rline__gutter';

/** `axe` is the source of axe.min.js. Returns one finding for each rule and element. */
export async function auditA11y(page, axe) {
  await page.addScriptTag({ content: axe });
  return page.evaluate(
    async ({ tags, off, excluded, signedOff }) => {
      const { violations } = await globalThis.axe.run(
        { include: [document.body], exclude: excluded },
        {
          runOnly: { type: 'tag', values: tags },
          rules: Object.fromEntries(off.map((id) => [id, { enabled: false }])),
          resultTypes: ['violations'],
          // A frame holds a previewed document, which is the user's.
          iframes: false,
        },
      );
      // Forced colours are the user's system palette, so their contrast is not the product's.
      const forced = matchMedia('(forced-colors: active)').matches;
      const exempt = (id, target) =>
        id === 'color-contrast' &&
        (forced || document.querySelector(target[0])?.matches(signedOff));
      return violations.flatMap(({ id, help, nodes }) =>
        nodes
          .filter(({ target }) => !exempt(id, target))
          .map(({ target, any, all, none }) => ({
            rule: id,
            target: target.flat().join(' '),
            expected: [...any, ...all, ...none].map(({ message }) => message).join('; ') || help,
          })),
      );
    },
    { tags, off: [...pageRules, ...unfinished], excluded, signedOff },
  );
}
