import type { Model, ModelMember, ModelType } from "./model.ts";

/**
 * The parts of a model a caller can ask for: export_model names them in `include`, the model lists them in `source.parts`.
 * Without any, a model holds its projects, types and the relations between types. Each row says what a part brings into
 * the model: lists beside `types`, facts on types and members, the analyses that explain them, and the parts it needs.
 * A part that is not asked for is absent with all it brings, never present and empty (the contract, schema/README.md).
 * The order of the rows is the order of `source.parts`.
 */
export const PARTS = {
  members: { needs: [], lists: ["members"], facts: [], analyses: [] },
  // Its rows are positions in `members`.
  memberEdgesCompact: { needs: ["members"], lists: ["memberEdgesCompact"], facts: [], analyses: [] },
  notes: { needs: [], lists: [], facts: ["notes", "aiTags"], analyses: ["notes"] },
  summaries: { needs: [], lists: [], facts: ["summary"], analyses: ["summaries"] },
  httpCalls: { needs: [], lists: [], facts: [], analyses: ["httpCalls"] },
} as const satisfies Record<string, {
  needs: readonly string[];
  lists: readonly (keyof Model)[];
  facts: readonly (keyof ModelType & keyof ModelMember)[];
  analyses: readonly (keyof Model["analyses"])[];
}>;

export type Part = keyof typeof PARTS;
type Rule = (typeof PARTS)[Part];
type Lists = Rule["lists"][number];
type Analyses = Rule["analyses"][number];

/** A model with the parts a caller asked for. What a part brings is absent without it. */
export type ModelOfParts = Omit<Model, Lists | "analyses"> & Partial<Pick<Model, Lists>> & {
  analyses: Omit<Model["analyses"], Analyses> & Partial<Pick<Model["analyses"], Analyses>>;
};

/** Every part: what the command line writes. */
export const ALL_PARTS = Object.keys(PARTS) as Part[];

/** What export_model writes when the caller names no `include`, as the contract says: projects, types, relations between types. */
export const DEFAULT_INCLUDE: readonly Part[] = [];

/** What of `include` is no part that EcmaScope knows, each name once. `memberEdges`, the form that is not compact, is none. */
export function unknownParts(include: readonly string[]): string[] {
  return [...new Set(include.filter(name => !Object.hasOwn(PARTS, name)))];
}

/** The refusal of a call with unknown parts, in the words the contract asks for: the caller reads the names after the colon. */
export function unknownPartsMessage(unknown: readonly string[]): string {
  return `Unknown include value(s): ${unknown.join(", ")}`;
}

/** The parts asked for, with those they need, in the order of the table. */
export function partsOf(include: readonly Part[]): Part[] {
  const wanted = new Set<Part>();
  const add = (part: Part): void => {
    if (wanted.has(part)) return;
    wanted.add(part);
    for (const needed of PARTS[part].needs) add(needed);
  };
  for (const part of include) add(part);
  return ALL_PARTS.filter(p => wanted.has(p));
}

/** Takes away from a whole model what the parts that are not wanted bring. `wanted` comes from `partsOf`. */
export function leaveOut(model: Model, wanted: readonly Part[]): ModelOfParts {
  const left: ModelOfParts = model;
  for (const part of ALL_PARTS.filter(p => !wanted.includes(p))) {
    const { lists, facts, analyses } = PARTS[part] as Rule;
    for (const list of lists) delete left[list];
    for (const node of [...left.types, ...left.members ?? []]) for (const fact of facts) delete node[fact];
    for (const analysis of analyses) delete left.analyses[analysis];
  }
  return left;
}
