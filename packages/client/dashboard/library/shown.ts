const HIDDEN =
  '[⟦⟧\\p{Cc}\\p{Cf}\\p{Default_Ignorable_Code_Point}\\p{Zl}\\p{Zp}\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u2800\\u3000]';
const PICTURE = '\\p{Extended_Pictographic}\\p{Emoji_Modifier}?\\ufe0f?';
/** An emoji is made of such characters and hides nothing, so in names and notes it stays whole. */
const IN_NOTES = new RegExp(`${PICTURE}(?:\\u200d${PICTURE})*|\\r?\\n|\\t|${HIDDEN}`, 'gu');
const IN_FILES = new RegExp(HIDDEN, 'gu');

const written = (char: string) =>
  `⟦U+${char.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}⟧`;

/** Text from somebody else: what could hide in it or turn it around is written out. */
export function shown(text: string, lines = false): string {
  return text.replace(IN_NOTES, (found) => {
    if (/^\p{Extended_Pictographic}/u.test(found)) return found;
    if (found.endsWith('\n') || found === '\t') return lines ? found : ' ';
    return written(found);
  });
}

const ENDING = /(?:⟦U\+000D⟧)?⟦U\+000A⟧$/;
/** A line of `shownFile`, and how it ends. */
export function lineOf(text: string): { text: string; ending: string } {
  const ending = ENDING.exec(text)?.[0] ?? '';
  return { text: text.slice(0, text.length - ending.length), ending };
}

/** A file for its review, with its line endings written out: the diff would make them all alike. */
export function shownFile(text: string): { text: string; count: number } {
  let count = 0;
  const encoded = text.replace(IN_FILES, (char, at: number) => {
    // These are marked so that typed text can't pass for a hidden character.
    const ends = char === '\n' || (char === '\r' && text[at + 1] === '\n');
    if (!ends && char !== '⟦' && char !== '⟧') count++;
    return written(char) + (char === '\n' ? '\n' : '');
  });
  return { count, text: encoded + (text && !text.endsWith('\n') ? '⟦No final newline⟧' : '') };
}
