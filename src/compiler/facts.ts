/**
 * What the compiler layer tells the rest of EcmaScope about a file. Plain data: no object of the compiler crosses this
 * border, so the compiler can run in its own process and can be replaced.
 */
import { typeKey } from "./keys.ts";

/** Lines count from 1; `end` is the last line of the declaration. `loc` counts lines that hold code. */
export interface Span {
  start: number;
  end: number;
  loc: number;
}

/**
 * What the code says about a declaration beyond its syntax: a note of its author (`keep`, `caution`), or a sign that it is
 * deprecated (`obsolete`) or has work left (`task`).
 */
export interface NoteFact {
  kind: "keep" | "caution" | "obsolete" | "task";
  /** The reason as written; absent when none is given. */
  text?: string;
  /** `comment`: our own spelling or a task comment; `attribute`: a tag of another tool; `suppression`: a rule turned off. */
  form: "comment" | "attribute" | "suppression";
  /** The tag, rule or keyword it was read from. */
  via?: string;
  line: number;
}

/** What comments say about a declaration. */
export interface Remarks {
  notes?: NoteFact[];
  /** The `@ai` keys other than notes, by their published names, as written. */
  tags?: Record<string, string>;
  /** The first sentence of its JSDoc comment, as plain text. */
  summary?: string;
}

export type TypeKind = "class" | "interface" | "enum";
export type MemberKind = "method" | "constructor" | "property" | "indexer" | "field";
export type MemberAccess = "public" | "protected" | "private";

/** A second file a type is written in: the template of a component. Lines as in `Span`. */
export interface Companion {
  /** Relative to the root of the analysis, as `FileFacts.path`. */
  path: string;
  /** SHA-256 of the bytes that were read. */
  hash: string;
  start: number;
  end: number;
  loc: number;
}

/** What Angular makes of a class, by its decorator: the names a template can use it by. */
export interface AngularFact {
  what: "component" | "directive" | "pipe";
  /** As written; empty when it is no written text, as a constant. */
  selector?: string;
  /** The name of a pipe. */
  pipe?: string;
  /** Inputs and outputs whose name in a template is not the name of the member: alias to member. */
  aliases?: Record<string, string>;
}

export interface MemberFact extends Span, Remarks {
  what: "member";
  /** What stands after the `#` of its ID: `calculateTotal`, `Cart.add`, `Cart.empty(static)`. */
  key: string;
  /** The written name in its normal form, or a reserved name that starts with `~`. */
  name: string;
  kind: MemberKind;
  nativeKind?: string;
  /** As written on a class member. For a declaration of a module or namespace, `exported` decides instead. */
  access: MemberAccess;
  exported: boolean;
  /** Written `static`, or declared in a namespace. Part of the ID. */
  static: boolean;
  abstract: boolean;
  /** Absent when there is no code to measure: a field, a signature without a body. */
  complexity?: number;
  /** The declaration without its body, its comments and the value of a constant; one line, shortened when long. */
  signature?: string;
  /** The companion its lines count in; absent: the file of the facts. */
  in?: string;
}

export interface TypeFact extends Span, Remarks {
  what: "type";
  /** What stands after the `#` of its ID; nested types as `Outer.Inner`. */
  key: string;
  name: string;
  typeParameters: string[];
  kind: TypeKind;
  nativeKind?: string;
  exported: boolean;
  abstract: boolean;
  members: MemberFact[];
  /** Types declared inside a namespace. */
  types: TypeFact[];
  /** Further files it is written in, after the file of the facts. */
  also?: Companion[];
  angular?: AngularFact;
}

export interface FileFacts {
  /** Relative to the root of the analysis, with forward slashes. */
  path: string;
  /** SHA-256 of the bytes that were read. */
  hash: string;
  lines: number;
  declarations: (TypeFact | MemberFact)[];
  /** The file only passes on what other files export. */
  barrel: boolean;
  /** Its first comments say that a tool wrote it. */
  generated: boolean;
  /** Task comments outside of any declaration. */
  notes?: NoteFact[];
  syntaxErrors: number;
  /** Templates that are named and were not read, with the reason. */
  templatesNotRead?: { path: string; reason: string }[];
  /**
   * A Vue file: what it is written with, and whether its template was read. `lang`: the language of its scripts, absent
   * without one; it decides whether the package is TypeScript.
   */
  sfc?: { setup: boolean; options: boolean; template: "read" | "none" | "other language" | "elsewhere"; lang?: "ts" | "tsx" | "js" | "jsx" };
}

/** Reads the declarations of files. */
export interface ReadRequest {
  type: "read";
  /** Absolute. */
  root: string;
  /** Relative to `root`. */
  files: string[];
}

/** Reads tsconfig files and those they reference. Nothing outside `boundary` is read, whatever they extend or include. */
export interface ConfigRequest {
  type: "configs";
  /** Absolute. */
  boundary: string;
  /** Relative to `boundary`. */
  configs: string[];
  /** Every package of the repository, its folder relative to `boundary`: a tsconfig can extend one of them by name. */
  packages: PackageSource[];
}

/** Paths count from the boundary. */
export interface ConfigFacts {
  configs: ConfigFact[];
  problems: ConfigProblem[];
}

export interface ConfigFact {
  path: string;
  /** The files it covers. */
  inputs: string[];
  /** It says itself which files these are. Without a word about it, it covers all below its folder. */
  namesInputs: boolean;
  references: string[];
  /** Folders the compiler writes into: `outDir` and `declarationDir`. */
  outputs: string[];
  /** The files read to know what it says: itself and those it extends, also through others. Those outside the boundary are not. */
  read: string[];
}

export interface ConfigProblem {
  path: string;
  line: number;
  message: string;
  /** The file is no valid JSON: what it says is not known. */
  fatal: boolean;
}

/** Asks the type checker what the names in the code stand for. Every path counts from `root`. */
export interface RelateRequest {
  type: "relate";
  /** Absolute. */
  root: string;
  /** Absolute: nothing outside is read, except the compiler's own libraries. */
  boundary: string;
  packages: PackageSource[];
  /** Each file belongs to one program. */
  programs: ProgramRequest[];
  /**
   * The programs to answer, by their index, in ascending order. The others are not answered, but files of theirs that are
   * named lead to them as before.
   */
  answer: number[];
  /**
   * The first of `answer`. Our process reads `answer` only; a stand-in from before `answer` (the tests of what happens when
   * memory or time runs out) reads this and answers every program from there.
   */
  from?: number;
  /** Every component, directive and pipe of the project that templates can name. */
  angular?: AngularPlace[];
}

/** A class of the project that templates can name, and where it is. */
export interface AngularPlace extends AngularFact {
  place: Place;
}

export interface PackageSource {
  folder: string;
  /** The text of its package.json. */
  manifest: string;
}

export interface ProgramRequest {
  /** The tsconfig whose options hold; without one, defaults that fit most projects. */
  config: string | undefined;
  files: string[];
  /** Declaration files of other programs that its tsconfig covers too: they can declare global names. */
  context: string[];
}

export type Request = ReadRequest | ConfigRequest | RelateRequest;

export type RelationKind = "call" | "inherit" | "use";

/**
 * A node of the model, within its file: `t:` is the module, `t:Cart` a type and `m:Cart.add` a member. What follows the
 * colon is the `key` of the declaration.
 */
export interface Place {
  path: string;
  key: string;
}

/**
 * The calls of a file, by where they lead. `local`: a parameter or a function declared inside another; such a call stays
 * inside its declaration and has no relation. The last four lead nowhere that could be found: on a value of type any or
 * unknown, of an import that leads nowhere (a package not installed, a file not there), by a name computed at run time, or
 * of what another call returns.
 */
export interface Calls {
  project: number;
  outside: number;
  local: number;
  untyped: number;
  missing: number;
  computed: number;
  result: number;
}

export const CALL_KINDS = ["project", "outside", "local", "untyped", "missing", "computed", "result"] as const satisfies readonly (keyof Calls)[];

/** The further files of the types among these declarations, inner types included. */
export function* companionsOf(declarations: (TypeFact | MemberFact)[]): Generator<Companion> {
  for (const d of declarations) {
    if (d.what !== "type") continue;
    yield* d.also ?? [];
    yield* companionsOf(d.types);
  }
}

/** Every component, directive and pipe among the facts of these files, with its place: what templates can name. */
export function angularPlaces(files: FileFacts[]): AngularPlace[] {
  const places: AngularPlace[] = [];
  const visit = (path: string, d: TypeFact | MemberFact) => {
    if (d.what !== "type") return;
    if (d.angular) places.push({ ...d.angular, place: { path, key: typeKey(d.key) } });
    for (const t of d.types) visit(path, t);
  };
  for (const f of files) for (const d of f.declarations) visit(f.path, d);
  return places;
}

export function noCalls(): Calls {
  return { project: 0, outside: 0, local: 0, untyped: 0, missing: 0, computed: 0, result: 0 };
}

export function addCalls(to: Calls, more: Calls): Calls {
  for (const k of CALL_KINDS) to[k] += more[k];
  return to;
}

/** What the code at `from` does with `to`, and in how many places. */
export interface Relation {
  from: string;
  to: Place;
  kind: RelationKind;
  count: number;
  /**
   * Where in the file: distinct lines from 1, ascending, at most MAX_LINES of them; `count` stays the whole number. Lines of a
   * template count in its own file, of a Vue file in the .vue. Absent where the relation has no place in the code, as for
   * what a file passes on: then the line is not known, which never means that there is no use.
   *
   * Only on the way from the compiler process: the client keeps them in `FileRelations.lines` (packLines), not as a list per
   * relation, which would hold a fifth more of an analysis.
   */
  lines?: number[];
}

/**
 * The lines of the relations of a file as the client keeps them, in one array: entry `i` of the first n + 1 (n relations)
 * is where the lines of relation `i` start in the same array, entry n where the last of them end; the lines follow.
 * Small files keep a list and larger ones an Int32Array (LINES_IN_A_LIST). Measured in konzept/a3/e1-messung.md.
 */
export type RelationLines = number[] | Int32Array;

/**
 * Up to this many entries the lines of a file are a list: a typed array costs some 200 bytes before its first value and
 * 4 a value, a list some 50 and 8. Most files of a project with many small files are below it.
 */
export const LINES_IN_A_LIST = 32;

/** A file's relations as they came, with their lines moved into one array of the file. */
export function packLines(file: FileRelations): FileRelations {
  const { relations } = file;
  if (!relations.some(r => r.lines)) return file;
  let size = relations.length + 1;
  for (const r of relations) size += r.lines?.length ?? 0;
  const lines: RelationLines = size <= LINES_IN_A_LIST ? new Array<number>(size).fill(0) : new Int32Array(size);
  let end = relations.length + 1;
  // New objects without the field: deleting it would leave each relation in a slower and larger form.
  const kept = relations.map(({ lines: own, ...r }, i) => {
    lines[i] = end;
    for (const line of own ?? []) lines[end++] = line;
    return r;
  });
  lines[relations.length] = end;
  return { ...file, relations: kept, lines };
}

/** The lines of relation `index` of a file; nothing where it has no place in the code. */
export function linesOf(file: FileRelations, index: number): number[] | undefined {
  const at = file.lines;
  if (!at) return file.relations[index]?.lines;
  const start = at[index]!, end = at[index + 1]!;
  return end > start ? Array.from(at.slice(start, end)) : undefined;
}

/** What templates name, by where it leads. */
export interface Markup {
  /**
   * Elements that are no HTML or SVG: they stand for a component. `outside`: one of a library (Vue templates; Angular counts
   * them as `other`).
   */
  components: { project: number; ambiguous: number; other: number; outside?: number };
  /** `other`: a directive that leads nowhere (Vue templates; Angular counts only what a selector matches). */
  directives: { project: number; ambiguous: number; other?: number };
  pipes: { project: number; other: number };
  /** Names in expressions: a member of the component, a name the template declares itself, or neither. */
  names: { project: number; local: number; other: number };
}

/** A place that sends an HTTP request, as the code says it. */
export interface HttpCallFact {
  /** `fetch`, `xhr`, `httpClient`, `axios`, `ky`, `ofetch` or `generated`. */
  client: string;
  /** Upper case; or the source text of what gives it. Never both. */
  verb?: string;
  verbExpression?: string;
  /** Fixed parts joined, the rest as `${expression}`; or the source text when nothing of it is fixed. Never both. */
  path?: string;
  pathExpression?: string;
  /** Something that was not followed can stand before the path. */
  baseKnown?: false;
  operationId?: string;
  /** The key of the declaration around it, as in `Relation.from`, and of its type. */
  from: string;
  holder: string;
  line: number;
}

export interface FileRelations {
  path: string;
  relations: Relation[];
  calls: Calls;
  /** The places that send an HTTP request, in the order of the file; absent in a file without one. */
  httpCalls?: HttpCallFact[];
  /** What it imports and nothing was found for, as written. */
  missingModules: string[];
  /** What the templates of its components name; absent in a file without one. */
  markup?: Markup;
  /** Types this file names as the target of a route or as the component an app starts with. */
  roles?: { to: Place; role: string }[];
  /** The lines of its relations, kept by the client (packLines); absent on the way and in a file whose relations have none. */
  lines?: RelationLines;
}

/** What the compiler read of the files of a project, gathered from the answer to `read`. */
export interface ReadResult {
  files: FileFacts[];
  skipped: { path: string; reason: string }[];
  minified: string[];
  compilerVersion: string;
}

/** What the names of a project stand for, gathered from the answers to `relate`. */
export interface RelateResult {
  files: FileRelations[];
  /** What packages export to others, by the entry file it is read from. */
  exported: { entry: string; places: Place[] }[];
  /** Files the compiler could not cope with. */
  unrelated: string[];
  /** Files of programs the compiler took too long for. */
  slow: string[];
  /**
   * The files each program loaded (`loaded`), by its index; a program the compiler could not make is not among them. A change
   * to one of these files can change the relations of that program, and of no other (konzept/07, 7.3).
   */
  loaded: { program: number; files: string[] }[];
}

export type WorkerMessage =
  | { type: "file"; facts: FileFacts }
  | { type: "skipped"; path: string; reason: string }
  /** Packed by a tool, so that there is nothing in it for people. */
  | { type: "minified"; path: string }
  | { type: "configs"; facts: ConfigFacts }
  | { type: "relations"; facts: FileRelations }
  /** What a package exports to others. */
  | { type: "exported"; path: string; places: Place[] }
  /** The compiler gave up on these files. */
  | { type: "unrelated"; paths: string[] }
  /**
   * The files the compiler loaded for a program, counted from the root: its own, those of other packages, declaration files
   * and JSON modules; within the boundary and not in node_modules, sorted.
   */
  | { type: "loaded"; program: number; files: string[] }
  /** A program was answered: how long it took, with the files it had to answer for. */
  | { type: "timed"; program: number; files: number; ms: number }
  /** `peakMb`: the most memory the process has held so far. */
  | { type: "done"; compilerVersion: string; peakMb: number }
  | { type: "failed"; message: string }
  /** It is still at work, without a file finished (pulse.ts). */
  | { type: "alive" };

/** A message as the process sends it: with the processor time its thread has used so far, in milliseconds, where it tells it. */
export type Sent = WorkerMessage & { cpuMs?: number };
