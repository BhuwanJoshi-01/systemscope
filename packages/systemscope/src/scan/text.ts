/**
 * Small text helpers for detectors that would otherwise reach for a regular expression whose
 * time grows faster than the file: scans of hostile code must stay linear.
 */

const SPACE = /\s/;
const WORD = /\w/;

/**
 * Where the run of whitespace and of the given words that ends at `end` begins: the start of
 * `public static ` in `…; public static void x(`. A word counts only as a whole word.
 * The same as cutting `(?:\s|\b(?:public|…)\b)*$` off `text.slice(0, end)`, in time that
 * grows with the run, not with the text before it.
 */
export function skipBack(text: string, end: number, words: ReadonlySet<string>): number {
  let at = end;
  for (;;) {
    while (at > 0 && SPACE.test(text[at - 1] as string)) at -= 1;
    let start = at;
    while (start > 0 && WORD.test(text[start - 1] as string)) start -= 1;
    if (start === at || !words.has(text.slice(start, at))) return at;
    at = start;
  }
}
