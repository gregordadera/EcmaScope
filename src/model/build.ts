import { createHash } from "node:crypto";
import { isBuiltin } from "node:module";
import { basename } from "node:path";
import type { Analysis, Package, Project, SourceFile } from "../analysis.ts";
import { isDeclaration as isDeclarationFile, isJavaScript, isTypeScriptSource, isVue } from "../files.ts";
import { addCalls, companionsOf, noCalls, type FileFacts, type Markup, type MemberFact, type ReadResult, type RelateResult, type Span, type TypeFact } from "../compiler/facts.ts";
import { clean, ordinal, shortened } from "../text.ts";
import { baseOf, escapePart, memberId, MEMBERS_ANALYSIS, moduleOf, nodeId, projectId, qualifiedNameOf, typeId } from "./ids.ts";
import { addRemarks, distinct, explicitRole, GENERATED_ANALYSIS, isGeneratedPath, NOTES_ANALYSIS, projectKind, summariesAnalysis } from "./remarks.ts";
import { rolesOf } from "./roles.ts";
import { edgesAnalysis, edgesOf } from "./edges.ts";
import { httpCallsOf } from "./http.ts";
import { MODEL_SCHEMA, type Access, type Model, type ModelMember, type ModelProject, type ModelType } from "./model.ts";
import { ALL_PARTS, leaveOut, partsOf, type ModelOfParts, type Part } from "./parts.ts";

/**
 * The version of docs/mapping.md, in the model as `source.mappingVersion`. From EcmaScope 0.1.0 on it is counted up
 * whenever the same code gives another model; test/mapping.test.ts notices when test/expected changes and it does not.
 */
export const MAPPING_VERSION = 1;

export interface BuildOptions {
  providerVersion: string;
  analyzedAt: Date;
  /** The stamp of the inputs, when there is one. */
  stamp?: string | undefined;
}

/**
 * Turns what the compiler read into a model: a building for every file and every type, a floor for every declaration.
 * `include` names the parts it holds (src/model/parts.ts); without it, all.
 */
export function buildModel(analysis: Analysis, options: BuildOptions): Model;
export function buildModel(analysis: Analysis, options: BuildOptions, include: readonly Part[]): ModelOfParts;
export function buildModel({ project: source, read, related }: Analysis, options: BuildOptions, include: readonly Part[] = ALL_PARTS): ModelOfParts {
  const parts = partsOf(include);
  const places = new Map(source.files.map(f => [f.path, f]));
  const builder = new Builder(source.files, read.files);
  // A declaration file beside its source (a.js with a.d.ts) comes second: the code decides, not its description.
  const isDeclaration = (f: FileFacts) => Number(isDeclarationFile(f.path));
  const files = [...read.files].sort((a, b) => isDeclaration(a) - isDeclaration(b) || ordinal(a.path, b.path));
  for (const f of files) {
    const place = places.get(f.path)!;
    // A page that only passes on what another file holds is an address all the same.
    if (!f.barrel || place.role) builder.file(f, place);
  }
  for (const { places } of related.exported) for (const place of places) builder.publish(place);
  for (const f of [...related.files].sort((a, b) => ordinal(a.path, b.path))) for (const { to, role } of f.roles ?? []) builder.role(to, role);
  const { projects, types, members } = builder.result();
  const generated = new Set(read.files.filter(f => f.generated || isGeneratedPath(f.path)).map(f => f.path));
  const { edges, memberEdges } = edgesOf(related.files, place => builder.idOf(place), types, members);
  const counts = { projects: projects.length, types: types.length, members: 0, edges: edges.length, memberEdges: 0 };
  const model = leaveOut({
    schema: MODEL_SCHEMA,
    source: {
      provider: "ecmascope",
      providerVersion: options.providerVersion,
      solution: clean(basename(source.root)) || "project",
      mappingVersion: MAPPING_VERSION,
      revision: revisionOf({ project: source, read, related }, options.providerVersion, options.stamp),
      ...(options.stamp === undefined ? {} : { buildInputs: options.stamp }),
      counts,
      analyzedAt: options.analyzedAt.toISOString(),
      parts,
    },
    projects,
    types,
    members,
    edges,
    memberEdgesCompact: memberEdges,
    warnings: warningsOf(source, read, related, parts),
    analyses: {
      members: MEMBERS_ANALYSIS, edges: edgesAnalysis(related.files.some(f => f.markup && !isVue(f.path)), read.files.some(f => f.sfc)), roles: rolesOf(types), notes: NOTES_ANALYSIS,
      // Of the members the file holds.
      summaries: summariesAnalysis(types, parts.includes("members") ? members : []), generated: GENERATED_ANALYSIS,
      httpCalls: httpCallsOf(related.files, {
        idOf: place => builder.idOf(place), isGenerated: path => generated.has(path), isTest: path => places.get(path)?.isTest === true,
        withoutRelations: related.unrelated.length + related.slow.length,
      }),
    },
  }, parts);
  // The numbers of what the file holds: 0 without members.
  counts.members = model.members?.length ?? 0;
  counts.memberEdges = model.memberEdgesCompact?.rows.length ?? 0;
  return model;
}

class Builder {
  private readonly projects = new Map<string, ModelProject>();
  private readonly types = new Map<string, ModelType>();
  private readonly members = new Map<string, ModelMember>();
  /** Lines with code of the declarations a type is made of. */
  private readonly typeLoc = new Map<string, number>();
  private readonly typeScript: Set<Package>;
  /** The beginning of all IDs of a file, by its path. */
  private readonly bases = new Map<string, string>();
  private readonly published = new Set<ModelType>();

  constructor(files: SourceFile[], facts: FileFacts[]) {
    this.typeScript = typeScriptPackages(files, facts);
  }

  file(facts: FileFacts, source: SourceFile): void {
    const module = moduleOf(source.pathInPackage);
    const folders = module.split("/");
    const place: Place = {
      path: facts.path,
      base: baseOf(source.package.name, source.pathInPackage),
      // What a test is may be told better one day: it decides about the project, never about an ID.
      project: this.project(source.package, source.isTest),
      // Dots separate the levels of a namespace, so they cannot stay in the name of a folder.
      ns: folders.slice(0, -1).map(s => s.replaceAll(".", "_")).join("."),
      generated: facts.generated || isGeneratedPath(facts.path),
    };
    this.bases.set(facts.path, place.base);
    const type = this.addType(place, {
      name: titleOf(folders, source.role !== undefined), qualifiedName: place.base, kind: "class", nativeKind: "module", access: "internal", modifiers: ["static"], outer: null,
      files: [{ path: facts.path, start: 1, end: facts.lines }], ...(source.role ? { role: { value: source.role, source: "rule" as const } } : {}),
    });
    if (facts.notes) addRemarks(type, { notes: facts.notes }, type.files.findIndex(f => f.path === facts.path));
    for (const d of facts.declarations) {
      if (d.what === "type") this.type(place, d, null);
      else this.addMember(type, place, d, true);
    }
  }

  /** The ID of a place the compiler named; nothing where the model has none, as for a file that only passes on. */
  idOf({ path, key }: { path: string; key: string }): string | undefined {
    const base = this.bases.get(path);
    if (base === undefined) return undefined;
    const id = nodeId(base, key);
    return this.types.has(id) || this.members.has(id) ? id : undefined;
  }

  /** What the code says a type is: it comes before a rule, and `@ai role` comes before it. The first one found counts. */
  role(place: { path: string; key: string }, value: string): void {
    const type = this.types.get(this.idOf(place) ?? "");
    if (type && type.role?.source !== "fact") type.role = { value, source: "fact" };
  }

  /** Others can import it: with a class or namespace, what it shows in the package too. */
  publish(place: { path: string; key: string }): void {
    const id = this.idOf(place);
    const member = this.members.get(id ?? ""), type = this.types.get(id ?? "");
    if (member) member.access = "public";
    if (type) this.published.add(type);
  }

  private spread(): void {
    const inner = Map.groupBy(this.types.values(), t => t.outer), members = Map.groupBy(this.members.values(), m => m.type);
    const open = [...this.published];
    for (let type = open.pop(); type; type = open.pop()) {
      type.access = "public";
      for (const m of members.get(type.id) ?? []) if (m.access === "internal") m.access = "public";
      open.push(...(inner.get(type.id) ?? []).filter(t => t.access === "internal"));
    }
  }

  result() {
    this.spread();
    const types = [...this.types.values()].sort((a, b) => ordinal(a.id, b.id));
    const members = [...this.members.values()].sort((a, b) => ordinal(a.id, b.id));
    for (const m of members) {
      const { metrics } = this.types.get(m.type)!;
      metrics.members++;
      if (m.complexity !== undefined) {
        metrics.methods++;
        metrics.complexity += m.complexity;
      }
      // A module is the code of its own floors; the types declared in the file are buildings of their own.
      if (this.types.get(m.type)!.nativeKind === "module") metrics.loc += m.loc;
    }
    for (const x of [...types, ...members]) if (x.notes) x.notes = distinct(x.notes);
    for (const t of types) {
      explicitRole(t);
      const lines = t.files.reduce((sum, f) => sum + f.end - f.start + 1, 0);
      t.metrics.loc = Math.min(lines, t.nativeKind === "module" ? t.metrics.loc : this.typeLoc.get(t.id)!);
    }
    return { projects: [...this.projects.values()].sort((a, b) => ordinal(a.id, b.id)), types, members };
  }

  private project(source: Package, isTest: boolean): string {
    const name = escapePart(source.name) + (isTest ? ".test" : "");
    const id = projectId(name);
    if (!this.projects.has(id)) {
      const language = this.typeScript.has(source) ? "typescript" : "javascript";
      this.projects.set(id, { id, name, path: source.path, folder: source.group, isTest, analyzed: true, language, ...projectKind(source.manifest, isTest) });
    }
    return id;
  }

  private type(place: Place, fact: TypeFact, outer: string | null): void {
    // A namespace and an object are holders: nothing of them is made with `new`.
    const modifiers = fact.nativeKind === "namespace" || fact.nativeKind === "object" ? ["static"] : fact.abstract ? ["abstract"] : [];
    const type = this.addType(place, {
      name: fact.typeParameters.length > 0 ? `${fact.name}<${fact.typeParameters.join(", ")}>` : fact.name,
      qualifiedName: qualifiedNameOf(place.base, fact.key), kind: fact.kind, ...(fact.nativeKind ? { nativeKind: fact.nativeKind } : {}),
      access: visibility(fact.exported), ...(modifiers.length > 0 ? { modifiers } : {}), outer,
      files: [{ path: place.path, start: fact.start, end: fact.end }],
    });
    this.typeLoc.set(type.id, (this.typeLoc.get(type.id) ?? 0) + fact.loc);
    // The template of a component: a further file, after the one of its code.
    for (const c of fact.also ?? []) {
      if (type.files.some(f => f.path === c.path)) continue;
      type.files.push({ path: c.path, start: c.start, end: c.end, ...(place.generated ? { generated: true } : {}) });
      this.typeLoc.set(type.id, this.typeLoc.get(type.id)! + c.loc);
    }
    addRemarks(type, fact, type.files.findIndex(f => f.path === place.path));
    for (const m of fact.members) this.addMember(type, place, m, fact.nativeKind === "namespace");
    for (const t of fact.types) this.type(place, t, type.id);
  }

  /** One type can be declared in several places: an interface in two blocks, a class with a namespace, a.js with a.d.ts. */
  private addType(place: Place, type: Omit<ModelType, "id" | "project" | "ns" | "generated" | "metrics">): ModelType {
    const id = typeId(type.qualifiedName);
    const known = this.types.get(id);
    const [part] = type.files;
    if (place.generated) part!.generated = true;
    if (!known) {
      const added = { id, project: place.project, ns: place.ns, ...type, generated: place.generated, metrics: { loc: 0, members: 0, methods: 0, complexity: 0 } };
      this.types.set(id, added);
      return added;
    }
    if (rank(type) > rank(known)) {
      known.name = type.name;
      known.kind = type.kind;
      for (const key of ["nativeKind", "modifiers"] as const) {
        if (type[key] === undefined) delete known[key];
        else Object.assign(known, { [key]: type[key] });
      }
    }
    known.access = wider(known.access, type.access);
    known.generated &&= place.generated;
    const same = known.files.find(f => f.path === part!.path);
    if (same) unite(same, part!);
    else known.files.push(part!);
    return known;
  }

  /** `ownedByModule`: a declaration of a module or namespace, where `export` decides who sees it. */
  private addMember(type: ModelType, place: Place, fact: MemberFact, ownedByModule: boolean): void {
    const id = memberId(qualifiedNameOf(place.base, fact.key));
    const file = type.files.findIndex(f => f.path === (fact.in ?? place.path));
    const access = ownedByModule ? visibility(fact.exported) : fact.access;
    const known = this.members.get(id);
    if (known) {
      // Overloads, get and set. What another file says about the same name only describes it.
      known.access = wider(known.access, access);
      addRemarks(known, fact, file);
      if (known.file !== file) return;
      unite(known, fact);
      known.loc = Math.min(known.loc + fact.loc, known.end - known.start + 1);
      if (fact.complexity !== undefined) known.complexity = (known.complexity ?? 0) + fact.complexity;
      return;
    }
    const modifiers = [...(ownedByModule || fact.static ? ["static"] : []), ...(fact.abstract ? ["abstract"] : [])];
    this.members.set(id, {
      id, type: type.id, name: fact.name, kind: fact.kind, ...(fact.nativeKind ? { nativeKind: fact.nativeKind } : {}),
      access, ...(modifiers.length > 0 ? { modifiers } : {}), file, start: fact.start, end: fact.end, loc: fact.loc,
      ...(fact.complexity === undefined ? {} : { complexity: fact.complexity }),
      ...(fact.signature ? { signature: fact.signature } : {}),
      ...(fact.nativeKind === "enum member" ? { enumMember: true as const } : {}),
    });
    addRemarks(this.members.get(id)!, fact, file);
  }
}

/** Where a declaration stands. `base` starts every ID of the file. */
interface Place {
  path: string;
  base: string;
  project: string;
  ns: string;
  /** A tool wrote the file. */
  generated: boolean;
}

/**
 * The packages whose code is TypeScript: those with a TypeScript file that someone wrote, a Vue file whose scripts are
 * TypeScript among them, and those of declaration files alone. JavaScript with declaration files beside it, written by hand
 * or by a tool, stays JavaScript.
 */
function typeScriptPackages(files: SourceFile[], facts: FileFacts[]): Set<Package> {
  const vue = new Map(facts.filter(f => f.sfc).map(f => [f.path, f.sfc!.lang]));
  const isScriptOf = (f: SourceFile, ...langs: string[]) => isVue(f.path) && langs.includes(vue.get(f.path) ?? "");
  const javaScript = new Set(files.filter(f => isJavaScript(f.path) || isScriptOf(f, "js", "jsx")).map(f => f.package));
  return new Set(files.filter(f => isTypeScriptSource(f.path) || isScriptOf(f, "ts", "tsx") || isDeclarationFile(f.path) && !javaScript.has(f.package)).map(f => f.package));
}

/**
 * The name of a module to be read by people. In a Next.js app a hundred files are called `page`, and in any project many
 * are called `index`: these carry their folder, `orders/[id] · page`, from the last one that has a name of its own.
 */
function titleOf(folders: string[], isCalledByPlace: boolean): string {
  const name = folders.at(-1)!;
  if (folders.length === 1 || !isCalledByPlace && name !== "index") return name;
  const above = folders.slice(0, -1);
  // [id], (group), @slot
  const from = above.findLastIndex(f => !/^[[(@]/.test(f));
  return `${above.slice(Math.max(0, from)).join("/")} · ${name}`;
}

const visibility = (exported: boolean): Access => (exported ? "internal" : "private");

const ACCESS: Access[] = ["private", "protected", "internal", "public"];

function wider(a: Access, b: Access): Access {
  return ACCESS.indexOf(a) >= ACCESS.indexOf(b) ? a : b;
}

/** Which of several declarations of one name says what it is. */
function rank(type: Pick<ModelType, "kind" | "nativeKind">): number {
  if (type.nativeKind === "namespace") return 0;
  return type.kind === "interface" ? (type.nativeKind === "type alias" ? 1 : 2) : 3;
}

function unite(known: Pick<Span, "start" | "end">, more: Pick<Span, "start" | "end">): void {
  known.start = Math.min(known.start, more.start);
  known.end = Math.max(known.end, more.end);
}

/**
 * The same for the same state of what was analysed, another after any change of it, whatever parts a model holds. Two
 * halves: `r2:<stamp>-<result>`. The stamp of the inputs lets a server that knows nothing else tell from a revision alone
 * whether the project is unchanged (export_model, `unlessRevision`); the result covers what the compiler found, the
 * relations among it. Without a stamp the first half is empty. Opaque to every reader.
 */
export function revisionOf({ project: source, read, related }: Analysis, providerVersion: string, stamp: string | undefined): string {
  const hash = createHash("sha256");
  const add = (...parts: string[]) => hash.update(parts.map(p => `${p}\0`).join(""));
  add("mapping", String(MAPPING_VERSION), "ecmascope", providerVersion, "typescript", read.compilerVersion);
  const packages = [...new Set(source.files.map(f => f.package))].sort((a, b) => ordinal(a.name, b.name));
  for (const p of packages) add("package", p.name, p.path, p.manifest);
  for (const f of [...read.files].sort((a, b) => ordinal(a.path, b.path))) {
    add(f.path, f.hash);
    for (const c of companionsOf(f.declarations)) add(c.path, c.hash);
  }
  // Installed packages are not part of the project, but let the compiler see more of it.
  // What a file adds later stands at the end, and only where it has something: the revisions of other files stay as they were.
  // The lines of relations say where, not what: they stay out (FileRelations.lines), so that the revision is what it was without them.
  for (const f of [...related.files].sort((a, b) => ordinal(a.path, b.path))) {
    add(f.path, JSON.stringify(f.httpCalls ? [f.relations, f.calls, f.markup ?? null, f.httpCalls] : f.markup ? [f.relations, f.calls, f.markup] : [f.relations, f.calls]));
  }
  return `r2:${stamp === undefined ? "" : stampHalf(stamp)}-${hash.digest("hex").slice(0, 32)}`;
}

/** The half of a stamp that a revision carries. */
export function stampHalf(stamp: string): string {
  return stamp.replace(/^sha256:/, "").slice(0, 32);
}

function warningsOf({ missing, files: sources }: Project, read: ReadResult, related: RelateResult, parts: readonly Part[]): string[] {
  const warnings: string[] = [];
  const add = (count: number, one: string, many: string, examples: string[] = []) => {
    if (count > 0) warnings.push(`${count === 1 ? one : `${count} ${many}`}${examples.length > 0 ? `: ${listed(examples)}` : "."}`);
  };
  const broken = read.files.filter(f => f.syntaxErrors > 0).map(f => f.path).sort(ordinal);
  add(broken.length, "1 file has syntax errors; what could be read of it is in the model", "files have syntax errors; what could be read of them is in the model", broken);
  add(read.skipped.length, "1 file could not be read and is missing", "files could not be read and are missing", read.skipped.map(s => `${s.path} (${s.reason})`).sort(ordinal));
  add(missing.tooLarge.length, "1 file is larger than 2 MB and is missing", "files are larger than 2 MB and are missing", missing.tooLarge);
  add(read.minified.length, "1 file is minified and is missing", "files are minified and are missing", [...read.minified].sort(ordinal));
  const templates = read.files.flatMap(f => (f.templatesNotRead ?? []).map(t => t.path === f.path ? `${f.path} (${t.reason})` : `${t.path} in ${f.path} (${t.reason})`)).sort(ordinal);
  add(templates.length, "1 template was not read", "templates were not read", templates);
  const unwritten = [...angularOf(read.files)].filter(({ fact }) => fact.selector === "" || fact.pipe === "").map(({ name, path }) => `${name} in ${path}`).sort(ordinal);
  add(unwritten.length, "1 component, directive or pipe has a selector or name that is no written text; templates are not matched to it", "components, directives or pipes have a selector or name that is no written text; templates are not matched to them", unwritten);
  if (missing.beyond > 0) warnings.push(`The project has more source files than fit into one model: the last ${missing.beyond}, in the order of their paths, are missing. Name a folder or a package to have it read whole.`);
  add(missing.packages.length, "1 folder is a package of its own and is missing; name the folder instead of the package.json to have it read", "folders are packages of their own and are missing; name the folder instead of the package.json to have them read", missing.packages);
  add(missing.outside.length, "1 file the tsconfig covers lies outside its folder and is missing; name the folder above it to have it read", "files the tsconfig covers lie outside its folder and are missing; name the folder above it to have them read", missing.outside);
  const outputs = missing.outputs.reduce((sum, o) => sum + o.files, 0);
  add(outputs, "1 file in a dist, build or coverage folder without TypeScript was taken for the output of a build and is missing", "files in dist, build or coverage folders without TypeScript were taken for the output of a build and are missing", missing.outputs.map(o => `${o.folder} (${o.files})`));
  add(missing.repositories.length, "1 folder is a repository of its own and is missing", "folders are repositories of their own and are missing", missing.repositories);
  add(missing.links.length, "1 link was not followed", "links were not followed", missing.links);
  add(missing.unreadable.length, "1 folder or file with settings could not be read", "folders or files with settings could not be read", missing.unreadable);
  add(missing.configs.length, "1 problem in a tsconfig", "problems in tsconfig files", missing.configs);
  if (sources.length === 0) warnings.push("The entry covers no source file; the model is empty.");
  add(missing.empty.length, "1 package has no source file", "packages have no source file", missing.empty);
  for (const [extension, count] of [...missing.unsupported].sort((a, b) => ordinal(a[0], b[0]))) {
    add(count, `1 ${extension} file is not read yet`, `${extension} files are not read yet`);
  }
  // Without relations, a file has no HTTP calls either: said only where the model has them.
  const [its, their] = parts.includes("httpCalls") ? ["its relations and HTTP calls are", "their relations and HTTP calls are"] : ["its relations are", "their relations are"];
  add(related.unrelated.length, `1 file was too much for the compiler; ${its} missing`, `files were too much for the compiler; ${their} missing`, [...related.unrelated].sort(ordinal));
  add(related.slow.length, `1 file belongs to a program the compiler took too long for; ${its} missing`, `files belong to a program the compiler took too long for; ${their} missing`, [...related.slow].sort(ordinal));
  const { packages, files } = missingModules(related, new Set(sources.map(f => f.package.name)));
  add(packages.length, "1 imported package is not installed; relations that need its types are missing", "imported packages are not installed; relations that need their types are missing", packages);
  add(files.length, "1 import leads to no file", "imports lead to no file", files);
  const c = related.files.reduce((sum, f) => addCalls(sum, f.calls), noCalls());
  const calls = Object.values(c).reduce((sum, n) => sum + n, 0), share = (n: number) => `${n} of ${calls} calls (${Math.max(1, Math.round((100 * n) / calls))} %)`;
  const unresolved = c.untyped + c.missing + c.computed + c.result;
  const why = ([[c.untyped, "on a value of type any or unknown"], [c.missing, "of an import that leads nowhere"], [c.computed, "by a name computed at run time"], [c.result, "of what another call returns"]] as const)
    .filter(([n]) => n > 0).map(([n, text]) => `${n} ${text}`);
  if (unresolved > 0) warnings.push(`${share(unresolved)} lead to something that could not be found, and have no relation: ${why.join(", ")}.`);
  if (c.local > 0) warnings.push(`${share(c.local)} are of parameters and functions declared inside another; they stay inside it and have no relation.`);
  warnings.push(...markupOf(related));
  warnings.push(...vueOf(sources, read, related));
  return warnings;
}

/** What only a project with Vue files is told: an old vue, and Nuxt, which imports for the code what it names. */
function vueOf(sources: SourceFile[], read: ReadResult, related: RelateResult): string[] {
  const vue = new Set(read.files.filter(f => f.sfc).map(f => f.path));
  if (vue.size === 0) return [];
  const warnings: string[] = [];
  const packages = new Map(sources.filter(f => vue.has(f.path)).map(f => [f.package.name, f.package]));
  const manifests = [...packages.values()].map(p => ({ name: p.name, manifest: parsed(p.manifest) }));
  const old = manifests.filter(({ manifest }) => (major(dependency(manifest, "vue")) ?? 3) < 3).map(p => p.name).sort(ordinal);
  if (old.length > 0) warnings.push(`${old.length === 1 ? "1 package with Vue files names" : `${old.length} packages with Vue files name`} vue below version 3; their templates are read as those of Vue 3: ${listed(old)}`);
  const nuxt = manifests.some(({ manifest }) => dependency(manifest, "nuxt") !== undefined)
    || sources.some(f => packages.has(f.package.name) && /^nuxt\.config\.[cm]?[jt]s$/.test(f.pathInPackage));
  if (nuxt) {
    const nowhere = related.files.filter(f => vue.has(f.path)).reduce((sum, f) => sum + (f.markup?.components.other ?? 0), 0);
    warnings.push(`Nuxt imports components, composables and utilities by itself; these imports are not followed, and ${nowhere} ${nowhere === 1 ? "element of a Vue template fits" : "elements of Vue templates fit"} no component and ${nowhere === 1 ? "has" : "have"} no relation.`);
  }
  return warnings;
}

type Manifest = Partial<Record<"dependencies" | "devDependencies" | "peerDependencies", Record<string, unknown>>>;

function parsed(manifest: string): Manifest {
  try {
    const value: unknown = JSON.parse(manifest);
    return typeof value === "object" && value !== null ? value as Manifest : {};
  } catch {
    return {};
  }
}

/** The range of versions a package.json asks for a package. */
function dependency(manifest: Manifest, name: string): string | undefined {
  for (const kind of ["dependencies", "devDependencies", "peerDependencies"] as const) {
    const range = manifest[kind]?.[name];
    if (typeof range === "string") return range;
  }
  return undefined;
}

/** The first version a range names, as `^2.7.14` names 2; nothing for a range that names none, such as `latest`. */
function major(range: string | undefined): number | undefined {
  const found = range && /(?:^|[\s^~=<>v])(\d+)(?:\.|$|\s)/.exec(range.trim());
  return found ? Number(found[1]) : undefined;
}

/** What templates name, summed over the files; nothing for a project without templates, and no line for what none of them names. */
function markupOf({ files }: RelateResult): string[] {
  const all = files.flatMap(f => f.markup ? [f.markup] : []);
  if (all.length === 0) return [];
  const sum = <T extends object>(pick: (m: Markup) => T): T => {
    const total = { ...pick(all[0]!) } as Record<string, number>;
    for (const m of all.slice(1)) for (const [k, n] of Object.entries(pick(m))) total[k] = (total[k] ?? 0) + n;
    return total as T;
  };
  const e = sum(m => m.components), d = sum(m => m.directives), p = sum(m => m.pipes), n = sum(m => m.names);
  const of = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  // Vue templates also count elements of a library, and directives that lead nowhere.
  const outside = e.outside ?? 0, nowhere = d.other ?? 0;
  const library = e.outside === undefined ? "" : `${of(outside, "leads", "lead")} to a component of a library and ${outside === 1 ? "has" : "have"} no relation, `;
  return ([
    [e.project + e.ambiguous + e.other + outside, `Templates name ${of(e.project + e.ambiguous + e.other + outside, "element", "elements")} that are no HTML or SVG: ${of(e.project, "leads", "lead")} to a component of the project, ${library}${of(e.ambiguous, "fits", "fit")} more than one and ${e.ambiguous === 1 ? "has" : "have"} no relation, ${of(e.other, "fits", "fit")} none of the project and ${e.other === 1 ? "has" : "have"} no relation.`],
    [d.project + d.ambiguous, `Templates apply ${of(d.project, "directive", "directives")} of the project; ${of(d.ambiguous, "more fits", "more fit")} more than one and ${d.ambiguous === 1 ? "has" : "have"} no relation.`],
    [nowhere, `Templates apply ${of(nowhere, "directive", "directives")} with v- that Vue does not know and that ${nowhere === 1 ? "leads" : "lead"} to nothing that could be found.`],
    [p.project + p.other, `Templates use ${of(p.project + p.other, "pipe", "pipes")}: ${p.project} of the project, ${p.other} from elsewhere without a relation.`],
    [n.project + n.local + n.other, `Expressions in templates name ${of(n.project + n.local + n.other, "thing", "things")}: ${of(n.project, "leads", "lead")} to a member of the component, ${of(n.local, "is", "are")} declared by the template itself and ${n.local === 1 ? "has" : "have"} no relation, ${of(n.other, "leads", "lead")} to nothing that could be found.`],
  ] as const).filter(([total]) => total > 0).map(([, line]) => line);
}

/** The components, directives and pipes among the facts, inner types included. */
function* angularOf(files: FileFacts[]): Generator<{ fact: NonNullable<TypeFact["angular"]>; name: string; path: string }> {
  function* visit(path: string, declarations: (TypeFact | MemberFact)[]): Generator<{ fact: NonNullable<TypeFact["angular"]>; name: string; path: string }> {
    for (const d of declarations) {
      if (d.what !== "type") continue;
      if (d.angular) yield { fact: d.angular, name: d.key, path };
      yield* visit(path, d.types);
    }
  }
  for (const f of files) yield* visit(f.path, f.declarations);
}

/** What was imported in vain. Pictures, styles and files that other warnings name are no surprise. */
function missingModules({ files }: RelateResult, own: Set<string>): { packages: string[]; files: string[] } {
  const packages = new Map<string, number>(), paths = new Set<string>();
  for (const f of files) for (const name of f.missingModules) {
    // `@/cart` and `~/cart` are names for a folder of the project: no package can be called so.
    if (/^(\.{0,2}\/|\.\.?$|@\/|[~#])/.test(name)) {
      if (/\/[^./]*$|\.[cm]?[jt]sx?$|\.vue$|^\.\.?$/i.test(name)) paths.add(`${name} in ${f.path}`);
      continue;
    }
    const found = /^(@[^/]+\/[^/]+|[^/]+)/.exec(name)?.[0] ?? name;
    if (own.has(found)) paths.add(`${name} in ${f.path}`);
    else {
      const title = isBuiltin(name) ? "@types/node" : found;
      packages.set(title, (packages.get(title) ?? 0) + 1);
    }
  }
  return { packages: [...packages].sort((a, b) => b[1] - a[1] || ordinal(a[0], b[0])).map(p => p[0]), files: [...paths].sort(ordinal) };
}

function listed(items: string[]): string {
  const shown = items.slice(0, 5).map(i => shortened(clean(i), 200)).join(", ");
  return items.length > 5 ? `${shown} and ${items.length - 5} more` : shown;
}
