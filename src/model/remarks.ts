import type { NoteFact, Remarks } from "../compiler/facts.ts";
import { MEMBER_TAG_KEYS, NONE, NOTE_SYNTAX, TASK_KEYWORDS, TYPE_TAG_KEYS } from "../notes.ts";
import type { Classified, ModelMember, ModelNote, ModelProject, ModelType, NotesAnalysis, SummariesAnalysis } from "./model.ts";

/** Files a tool writes, by their names: `orders.generated.ts`, `api.g.ts`, anything in `__generated__`. */
const GENERATED_PATH = /\.generated\.[^/]+$|\.g\.tsx?$|(^|\/)__generated__\//i;

export function isGeneratedPath(path: string): boolean {
  return GENERATED_PATH.test(path);
}

/** Adds what the comments of one declaration say; `file` is the position of its file in `files` of the type that holds it. */
export function addRemarks(target: ModelType | ModelMember, remarks: Remarks, file: number): void {
  if (remarks.notes?.length) target.notes = [...target.notes ?? [], ...remarks.notes.map(n => noteOf(n, file))];
  if (remarks.tags) target.aiTags = { ...target.aiTags, ...remarks.tags };
  // Of several declarations, the first that has documentation speaks for all.
  if (remarks.summary && !target.summary) target.summary = remarks.summary;
}

export function noteOf({ kind, text, form, via, line }: NoteFact, file: number): ModelNote {
  return { kind, ...(text ? { text } : {}), form, ...(via ? { via } : {}), file, line };
}

/** `@ai role="…"` says what a type is, before any rule; `@ai role="none"` that no rule may give it one. */
export function explicitRole(type: ModelType): void {
  const written = type.aiTags?.["role"];
  if (written === undefined) return;
  delete type.role;
  if (NONE.test(written)) type.roleExplicitlyNone = true;
  else if (written !== "") type.role = { value: written, source: "explicit" };
}

/** In a list of notes, the same line read twice (overloads of one function, get and set) counts once. */
export function distinct(notes: ModelNote[]): ModelNote[] {
  const seen = new Set<string>();
  return notes
    .filter(n => !seen.has(JSON.stringify(n)) && seen.add(JSON.stringify(n)))
    .sort((a, b) => a.file - b.file || a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

/**
 * What a package is, from its package.json. Only what it says clearly: `bin` makes a program, a script that runs Next.js an
 * app, `main` or `exports` a library. Whatever else it is, is not guessed.
 */
export function projectKind(manifest: string, isTest: boolean): Pick<ModelProject, "outputKind" | "publicApi"> {
  if (isTest) return { outputKind: "test" };
  let json: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(manifest);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    json = parsed as Record<string, unknown>;
  } catch {
    return {};
  }
  const scripts = typeof json["scripts"] === "object" && json["scripts"] !== null ? Object.values(json["scripts"]) : [];
  const runsNext = scripts.some(s => typeof s === "string" && /(^|[\s;&|])next\s+(dev|start|build)\b/.test(s));
  const offers = ["main", "module", "exports", "types", "typings"].some(key => json[key] !== undefined);
  const outputKind = json["bin"] !== undefined || runsNext ? "exe" : offers ? "library" : undefined;
  const publicApi: Classified<"explicit"> | undefined = json["private"] === true ? { value: "internal", source: "explicit" }
    : typeof json["name"] === "string" && (offers || json["bin"] !== undefined) ? { value: "external", source: "explicit" } : undefined;
  return { ...(outputKind ? { outputKind } : {}), ...(publicApi ? { publicApi } : {}) };
}

export const NOTES_ANALYSIS: NotesAnalysis = {
  version: 2,
  syntax: NOTE_SYNTAX,
  placement: "lineBeforeDeclaration",
  aiTags: { example: '// @ai role="Repository"', typeKeys: [...TYPE_TAG_KEYS], memberKeys: [...MEMBER_TAG_KEYS] },
  signs: {
    obsolete: "The JSDoc tag @deprecated, with the text that follows it on its line.",
    task: "A comment line that starts with one of the task keywords in capitals, anywhere in the file; it belongs to the innermost declaration around it, or to the module.",
    taskKeywords: [...TASK_KEYWORDS],
    limits: [
      "A note stands in a comment directly above the declaration, with no blank line between, or between its decorators. Above `export const a = 1, b = 2` it holds for both.",
      "Keys and values are read as written: lower case, values in double quotes, one `@ai` line holds all its keys. Keys other than those in aiTags are not read.",
      "Also read as keep: the JSDoc tag @public (form attribute), and eslint-disable or eslint-disable-next-line for no-unused-vars or @typescript-eslint/no-unused-vars directly above the declaration (form suppression). A rule turned off for a whole file is not.",
      "A module has no line above it: notes stand on its declarations; task comments outside of them belong to the module.",
    ],
  },
};

export function summariesAnalysis(types: ModelType[], members: ModelMember[]): SummariesAnalysis {
  const documented = members.filter(m => m.nativeKind !== "enum member" && m.kind !== "indexer" && !m.name.startsWith("~"));
  const declared = types.filter(t => t.nativeKind !== "module");
  return {
    version: 1,
    types: declared.filter(t => t.summary).length,
    typesTotal: declared.length,
    members: documented.filter(m => m.summary).length,
    membersTotal: documented.length,
    summary: "The first sentence of the JSDoc comment (/** … */) directly above the declaration, up to its first tag, as plain text; {@link x} becomes its text. At most 300 characters.",
    limits: ["Modules have none: a comment at the top of a file is not taken for one.", "Comments that start with // or /* are no documentation."],
  };
}

export const GENERATED_ANALYSIS = {
  version: 1,
  limits: [
    "Told by the text alone, nothing is run: a file whose comments before the first code say @generated, auto-generated or do not edit, or whose name ends in .generated.*, .g.ts or .g.tsx, or that lies in a folder __generated__.",
    "A type is generated when every file it is declared in is.",
  ],
};
