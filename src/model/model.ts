/** The part of `codecivitas.model/0.1` that EcmaScope writes. The contract itself lives in CodeCivitas, in `schema/`. */
export const MODEL_SCHEMA = "codecivitas.model/0.1";

export type Access = "public" | "internal" | "protected" | "private";

/**
 * Where a value comes from, in the words of the contract and no others: certain from the code, stated by a developer,
 * given by a rule, or guessed. test/vocabulary.test.ts reads a model and finds no other word.
 */
export const SOURCES = ["fact", "explicit", "rule", "inferred"] as const;
export type Source = (typeof SOURCES)[number];

/** A value with where it comes from. */
export interface Classified<S extends Source = Source> {
  value: string;
  source: S;
}

/** A note of the author, or a sign the code gives, on a type or member. */
export interface ModelNote {
  kind: "keep" | "caution" | "obsolete" | "task";
  text?: string;
  form: "comment" | "attribute" | "suppression";
  via?: string;
  /** Position in `files` of the type that holds it. */
  file: number;
  line: number;
}

export interface Model {
  schema: typeof MODEL_SCHEMA;
  source: {
    provider: "ecmascope";
    providerVersion: string;
    solution: string;
    /** The version of the rules in docs/mapping.md. */
    mappingVersion: number;
    revision: string;
    /** The stamp of what the analysis read (src/session/stamp.ts); absent where it cannot be told. */
    buildInputs?: string;
    counts: { projects: number; types: number; members: number; edges: number; memberEdges: number };
    analyzedAt: string;
    parts: string[];
  };
  projects: ModelProject[];
  types: ModelType[];
  members: ModelMember[];
  edges: ModelEdge[];
  memberEdgesCompact: MemberEdges;
  warnings: string[];
  analyses: {
    members: MembersAnalysis; edges: EdgesAnalysis; roles: RolesAnalysis; notes: NotesAnalysis; summaries: SummariesAnalysis;
    generated: { version: number; limits: string[] };
    httpCalls: HttpCallsAnalysis;
  };
}

/** The places that send an HTTP request (part `httpCalls`). */
export interface HttpCallsAnalysis {
  version: number;
  /** Every call, also those beyond `cap`. */
  total: number;
  cap?: number;
  /** Calls per client, every one. */
  byClient?: Record<string, number>;
  meaning: string;
  items: ModelHttpCall[];
  limits: string[];
}

export interface ModelHttpCall {
  client: string;
  verb?: string;
  verbExpression?: string;
  path?: string;
  pathExpression?: string;
  baseKnown?: false;
  operationId?: string;
  member?: string;
  type?: string;
  file: string;
  line: number;
}

/** A relation between two types. */
export interface ModelEdge {
  from: string;
  to: string;
  kind: "call" | "inherit" | "use";
  count: number;
}

/** Relations between members. A row is [from, to, kind, count]: positions in `members` and in `kinds`. */
export interface MemberEdges {
  kinds: string[];
  rows: [number, number, number, number][];
}

export interface ModelProject {
  id: string;
  name: string;
  path: string;
  folder: string | null;
  isTest: boolean;
  analyzed: boolean;
  language: "typescript" | "javascript";
  outputKind?: "exe" | "library" | "test";
  publicApi?: Classified<"explicit">;
}

export interface ModelType {
  id: string;
  project: string;
  ns: string;
  name: string;
  qualifiedName: string;
  kind: "class" | "interface" | "enum";
  nativeKind?: string;
  access: Access;
  modifiers?: string[];
  outer: string | null;
  generated: boolean;
  files: { path: string; start: number; end: number; generated?: true }[];
  /** What a framework calls it for, told by its place (a rule), or what its author says it is (explicit). */
  role?: Classified<"rule" | "fact" | "explicit">;
  /** The author says on purpose that it has no role. */
  roleExplicitlyNone?: true;
  notes?: ModelNote[];
  aiTags?: Record<string, string>;
  summary?: string;
  metrics: { loc: number; members: number; methods: number; complexity: number };
}

export interface ModelMember {
  id: string;
  type: string;
  name: string;
  kind: "method" | "constructor" | "property" | "indexer" | "field";
  nativeKind?: string;
  access: Access;
  modifiers?: string[];
  /** Position in `files` of its type. */
  file: number;
  start: number;
  end: number;
  loc: number;
  complexity?: number;
  signature?: string;
  enumMember?: true;
  notes?: ModelNote[];
  aiTags?: Record<string, string>;
  summary?: string;
}

export interface EdgesAnalysis {
  version: number;
  limits: string[];
}

export interface NotesAnalysis {
  version: number;
  syntax: Record<string, { example: string; pattern: string }>;
  placement: string;
  aiTags: { example: string; typeKeys: string[]; memberKeys: string[] };
  signs: { obsolete: string; task: string; taskKeywords: string[]; limits: string[] };
}

export interface SummariesAnalysis {
  version: number;
  types: number;
  typesTotal: number;
  members: number;
  membersTotal: number;
  summary: string;
  limits: string[];
}

export interface RolesAnalysis {
  version: number;
  rules: { value: string; source: Source; rule: string }[];
  values: { value: string; types: number }[];
  limits: string[];
}

export interface MembersAnalysis {
  version: number;
  ids: string;
  typeIds: string;
  idForms: { name: string; form: string; example: string }[];
  stable: string;
  complexity: string;
  signature: string;
}
