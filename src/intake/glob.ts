/**
 * Patterns for paths, as .gitignore and workspace definitions use them. They come from the analysed project, so they are
 * matched without regular expressions: no pattern can make this take more than its length times that of the path.
 */
export class Glob {
  private readonly segments: ("**" | ((name: string) => boolean))[];
  private readonly dots: boolean;

  /** `dots`: whether `*` and `**` also match names that start with a dot. */
  constructor(pattern: string, dots: boolean) {
    this.segments = pattern.split("/").map(s => (s === "**" ? s : nameMatcher(tokens(s), dots)));
    this.dots = dots;
  }

  matches(path: string): boolean {
    return this.matchesNames(path.split("/"));
  }

  /** The same for a path split at its slashes. */
  matchesNames(names: readonly string[]): boolean {
    return wildcard(this.segments, names, s => s === "**", (s, name) => (s as (name: string) => boolean)(name), name => this.dots || !name.startsWith("."));
  }
}

/** Longer ones are no patterns anybody wrote. */
export const LONGEST_PATTERN = 1000;

type Token = { any: "one" | "many" } | { is: string } | { of: (c: string) => boolean };

/** The classic walk with one way back, to the last wildcard: what an earlier one could match, a later one can too. */
function wildcard<P, T>(pattern: P[], text: readonly T[], isMany: (p: P) => boolean, isOne: (p: P, t: T) => boolean, swallows: (t: T) => boolean): boolean {
  let p = 0, t = 0, back = -1, from = 0;
  while (t < text.length) {
    if (p < pattern.length && isMany(pattern[p]!)) {
      back = p++;
      from = t;
    } else if (p < pattern.length && isOne(pattern[p]!, text[t]!)) {
      p++;
      t++;
    } else if (back >= 0 && swallows(text[from]!)) {
      p = back + 1;
      t = ++from;
    } else return false;
  }
  while (p < pattern.length && isMany(pattern[p]!)) p++;
  return p === pattern.length;
}

/**
 * What a name must be to match one segment of a pattern. A name is matched by its characters, as `[...name]` gives them;
 * most patterns are a name or have a single `*` (`*.log`, `tsconfig.*.json`), and those are told without taking the name
 * apart, with the same answer.
 */
function nameMatcher(pattern: Token[], dots: boolean): (name: string) => boolean {
  // A name with a dot first is only matched by a pattern that writes the dot.
  const dot = !dots && !(pattern[0] && "is" in pattern[0]);
  const literal = (list: Token[]) => (list.every(t => "is" in t && !/[\uD800-\uDFFF]/.test(t.is)) ? list.map(t => (t as { is: string }).is).join("") : undefined);
  const many = pattern.filter(t => "any" in t && t.any === "many").length;
  const star = pattern.findIndex(t => "any" in t && t.any === "many");
  const whole = many === 0 ? literal(pattern) : undefined;
  const before = many === 1 ? literal(pattern.slice(0, star)) : undefined, after = many === 1 ? literal(pattern.slice(star + 1)) : undefined;
  if (whole !== undefined) return name => name === whole;
  if (before !== undefined && after !== undefined) {
    // No surrogate in either: where they end and begin in the name, a character ends and begins.
    return name => !(dot && name.startsWith(".")) && name.length >= before.length + after.length && name.startsWith(before) && name.endsWith(after);
  }
  return name => !(dot && name.startsWith(".")) && wildcard(pattern, [...name], t => "any" in t && t.any === "many",
    (t, c) => ("is" in t ? t.is === c : "of" in t ? t.of(c) : true), () => true);
}

function tokens(segment: string): Token[] {
  const out: Token[] = [];
  const chars = [...segment];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c === "*") {
      if (out.length === 0 || !("any" in out.at(-1)!) || (out.at(-1) as { any: string }).any !== "many") out.push({ any: "many" });
    } else if (c === "?") out.push({ any: "one" });
    else if (c === "\\" && i + 1 < chars.length) out.push({ is: chars[++i]! });
    else if (c === "[") {
      const end = chars.indexOf("]", i + (chars[i + 1] === "!" || chars[i + 1] === "^" ? 3 : 2));
      if (end < 0) out.push({ is: c });
      else {
        out.push({ of: charSet(chars.slice(i + 1, end)) });
        i = end;
      }
    } else out.push({ is: c });
  }
  return out;
}

function charSet(chars: string[]): (c: string) => boolean {
  const not = chars[0] === "!" || chars[0] === "^";
  const list = not ? chars.slice(1) : chars;
  const ranges: [string, string][] = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i + 1] === "-" && i + 2 < list.length) {
      ranges.push([list[i]!, list[i + 2]!]);
      i += 2;
    } else ranges.push([list[i]!, list[i]!]);
  }
  return c => ranges.some(([a, b]) => a <= c && c <= b) !== not;
}

const MOST_ALTERNATIVES = 100;

/** `packages/{a,b}` as `packages/a` and `packages/b`. Beyond a sane number the rest stays as it is and matches nothing. */
export function expandBraces(pattern: string): string[] {
  const done: string[] = [], open = [pattern];
  while (open.length > 0) {
    const next = open.pop()!;
    const found = /\{([^{}]*,[^{}]*)\}/.exec(next);
    if (!found || open.length + done.length > MOST_ALTERNATIVES) done.push(next);
    else for (const part of found[1]!.split(",")) open.push(next.slice(0, found.index) + part + next.slice(found.index + found[0].length));
  }
  return done;
}
