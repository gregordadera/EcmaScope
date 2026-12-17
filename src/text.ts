/**
 * Text of the analysed project ends up in terminals and in what an agent reads. Control characters can drive a terminal, and
 * those that turn the direction of a text can make it look like another one.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/** One line without such characters. */
export function clean(text: string): string {
  return text.replace(/\s+/g, " ").replace(UNSAFE, "").trim();
}

/** The same characters written out, for names that must stay apart: `\u202e`. */
export function spelled(text: string): string {
  return text.replace(UNSAFE, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** The same characters as in the address of a web page: `%E2%80%AE`. */
export function encoded(text: string): string {
  return text.replace(UNSAFE, encodeURIComponent);
}

export function shortened(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** The same order on every machine, whatever its language. */
export function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
