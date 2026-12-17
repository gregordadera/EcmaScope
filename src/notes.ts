/**
 * How code notes and `@ai` keys are written. The same patterns find them when EcmaScope reads a file and go into the model
 * (`analyses.notes.syntax`), so that another tool that writes a note can be sure the next analysis sees it.
 *
 *     // @ai keep="Loaded by the plugin host"
 *     /** @ai caution="Format is shared with the backend" role="parser" *\/
 *
 * The patterns use only what .NET and JavaScript read alike: no lookbehind, no flags, named groups as `(?<name>…)`.
 */

/** Keys that are notes; every other key is a tag. */
export const NOTE_KINDS = ["keep", "caution"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** The keys AICB reads on types, by their published names, so that an agent learns one set for both languages. */
export const TYPE_TAG_KEYS = [
  "context", "domain", "role", "layer", "priority", "complexity", "sideEffects", "stability", "responsibility", "pattern",
  "dependencyType", "determinism", "dataAccess", "interaction", "validation", "errorHandling",
] as const;
/** And on members. */
export const MEMBER_TAG_KEYS = ["context", "domain", "role", "layer", "priority", "complexity", "sideEffects", "stability"] as const;
/** Older names that still count. */
export const TAG_ALIASES: Record<string, string> = { importance: "priority" };
/** Values that say on purpose that a key has none: no guess may fill it. */
export const NONE = /^(none|null|empty)$/i;

/** Task comments: `// TODO: …`, `/* FIXME *\/`, `* HACK(name) …`. */
export const TASK_KEYWORDS = ["TODO", "FIXME", "HACK"] as const;

const KEY = "[A-Za-z_][A-Za-z0-9_]*";
const PAIR = `${KEY}[ \\t]*=[ \\t]*"[^"]*"`;
/** `//`, or the start of a comment `/*` or `/**`, or a line of a comment that starts with `*`; then `@ai`. */
const LEAD = "^[ \\t]*(?://+|/\\*+|\\*+)[ \\t]*@ai[ \\t]+";

/** A line with a note of this kind; its reason is the group `reason`. Other keys may stand before it. */
function notePattern(kind: NoteKind): string {
  return `${LEAD}(?:${PAIR}[ \\t]+)*${kind}[ \\t]*=[ \\t]*"(?<reason>[^"]*)"`;
}

export const NOTE_SYNTAX: Record<NoteKind, { example: string; pattern: string }> = {
  keep: { example: '// @ai keep="<reason>"', pattern: notePattern("keep") },
  caution: { example: '// @ai caution="<reason>"', pattern: notePattern("caution") },
};

/** Any line with `@ai`, with the pairs that follow it. */
const AI_LINE = new RegExp(`${LEAD}(?<pairs>${PAIR}(?:[ \\t]+${PAIR})*)`);
const PAIRS = /([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*"([^"]*)"/g;

/** The keys and values of an `@ai` line, as written; nothing when the line has none. */
export function aiPairs(line: string): [string, string][] | undefined {
  const pairs = AI_LINE.exec(line)?.groups?.["pairs"];
  return pairs === undefined ? undefined : [...pairs.matchAll(PAIRS)].map(m => [m[1]!, m[2]!]);
}
