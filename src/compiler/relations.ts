import ts from "typescript";
import { isJavaScript, isVue } from "../files.ts";
import { MAX_LINES } from "../limits.ts";
import { noCalls, type Calls, type FileRelations, type Markup, type Place, type Relation, type RelationKind } from "./facts.ts";
import { HttpCalls } from "./http.ts";
import { constructorKey, isMemberKey, isTypeKey, keyOf, memberKey, MODULE_KEY, TEMPLATE, topKey, typeKey } from "./keys.ts";
import { Owners, type Owner } from "./owners.ts";
import { pulse } from "./pulse.ts";
import { componentOptions, holdingObject, isPlainConst, isTopObject, objectOf } from "./shapes.ts";
import { rolesIn } from "./routes.ts";
import type { Collect, Resolver, TemplateRelations } from "./templates.ts";
import { scriptOf } from "./read.ts";
import { loadVue, readSfc, type Generated, type TemplateParts, type VueFiles } from "./vue.ts";
import { Lines } from "./measure.ts";

const K = ts.SyntaxKind;
const F = ts.SymbolFlags;

/** What a name stands for: declarations of our own code, something outside of it, or nothing that could be found. */
interface Target extends Place {
  holder: string;
  /** The constructor of a class, when it is written. */
  start: string | undefined;
}
type Meaning = Target[] | "outside" | undefined;

/** Reads from one program what the names in its files stand for. */
export class Relator {
  private readonly program: ts.Program;
  private readonly checker: ts.TypeChecker;
  /** The path in the model of a file of the program, or nothing when it is not in the model. */
  private readonly pathOf: (file: ts.SourceFile) => string | undefined;

  private described: [string, string?][] | undefined;
  /** What the templates of Angular components name; absent in a project without them. */
  private readonly templates: TemplateRelations | undefined;

  /** The tools for Vue files, when the request has some. */
  private readonly vue: VueFiles | undefined;

  constructor(program: ts.Program, pathOf: (file: ts.SourceFile) => string | undefined, templates?: TemplateRelations, vue?: VueFiles) {
    this.program = program;
    this.checker = program.getTypeChecker();
    this.pathOf = pathOf;
    this.templates = templates;
    this.vue = vue;
  }

  /**
   * `name` is the file as the program knows it, `path` as the model does. `collect` takes each place that gives a relation,
   * with its line in the file as it was written.
   */
  relations(name: string, path: string, collect?: Collect): Omit<FileRelations, "missingModules"> {
    const file = this.program.getSourceFile(name);
    if (!file) throw new Error(`The compiler has not read ${path}.`);
    const vue = this.vue && isVue(file.fileName) ? vueSourceOf(file, this.vue) : undefined;
    if (vue) {
      const reading = new Reading(this.checker, file, path, d => this.place(d), undefined, vue.written(file), vue, collect);
      const http = reading.http = new HttpCalls(this.program, node => reading.line(node));
      reading.read(file, { key: MODULE_KEY, holder: MODULE_KEY });
      const markup = vue.markup();
      const httpCalls = http.found;
      return { path, relations: [...reading.relations.values()], calls: reading.calls, ...(httpCalls.length > 0 ? { httpCalls } : {}), ...(markup ? { markup } : {}) };
    }
    const owners = ownersOf(file);
    const reading = new Reading(this.checker, file, path, d => this.place(d), isScript(file) ? owners : undefined, written(file, owners), undefined, collect);
    const http = reading.http = new HttpCalls(this.program, node => reading.line(node));
    reading.read(file, owners.around(file));
    // A file that only passes on is in the model only when a framework calls it. Then it leads to what it passes on.
    if (owners.barrel) for (const { path, key } of this.exported(name)) reading.relations.set(`${path}\0${key}`, { from: MODULE_KEY, to: { path, key }, kind: "use", count: 1 });
    const markup = this.markup(name, path, (from, to, kind, line) => {
      reading.add(to.map(p => ({ ...p, holder: p.key, start: undefined })), kind, from, line);
      collect?.(from, to, kind, line);
    });
    const roles = file.text.includes("@angular/") ? rolesIn(file, this.resolver(file, path)) : [];
    const httpCalls = http.found;
    return {
      path, relations: [...reading.relations.values()], calls: reading.calls, ...(httpCalls.length > 0 ? { httpCalls } : {}), ...(markup ? { markup } : {}),
      ...(roles.length > 0 ? { roles } : {}),
    };
  }

  /**
   * What the templates of the components of a file name, given to `collect` with the line of each place. Nothing when the
   * file has no template that could be read.
   */
  markup(name: string, path: string, collect: Collect): FileRelations["markup"] {
    const file = this.program.getSourceFile(name);
    if (!this.templates || !file) return undefined;
    return this.templates.relate(this.program, file, path, this.resolver(file, path), collect);
  }

  /** What code of Angular needs of this relator: the type checker, and where in the model a declaration is. */
  private resolver(file: ts.SourceFile, path: string): Resolver {
    const reading = new Reading(this.checker, file, path, d => this.place(d), undefined, written(file, ownersOf(file)));
    return {
      checker: this.checker,
      meaning: symbol => {
        const found = reading.meaningOf(symbol);
        return Array.isArray(found) ? found.map(({ path, key }) => ({ path, key })) : found;
      },
      place: d => {
        const found = this.place(d);
        return found && { path: found.path, key: found.key };
      },
    };
  }

  /**
   * Whether a file names a module itself. The code the tools make of a Vue file names modules of its own, such as `vue`:
   * only those written in the file count.
   */
  names(file: string, module: string): boolean {
    if (!this.vue || !isVue(file)) return true;
    const source = this.vue.generated(file)?.source ?? "";
    return [`"${module}"`, `'${module}'`, `\`${module}\``].some(quoted => source.includes(quoted));
  }

  /** Whether types that are loaded describe a module without being found under its name: `node:fs`, or `*.svg`. */
  describes(module: string): boolean {
    this.described ??= this.checker.getAmbientModules().map(s => s.name.slice(1, -1).split("*") as [string, string?]);
    return this.described.some(([start, end]) => (end === undefined ? module === start : module.length >= start.length + end.length && module.startsWith(start) && module.endsWith(end)));
  }

  /** The declarations that a file exports, followed through files that only pass them on. */
  exported(name: string): Place[] {
    const file = this.program.getSourceFile(name);
    const places = new Map<string, Place>();
    const seen = new Set<ts.Symbol>();
    const open = [file && this.checker.getSymbolAtLocation(file)];
    while (open.length > 0) {
      const module = open.pop();
      if (!module || seen.has(module)) continue;
      seen.add(module);
      const whole = module.exports?.get(ts.InternalSymbolName.ExportEquals);
      for (const s of [...(whole ? [whole] : []), ...this.checker.getExportsOfModule(module)]) {
        const target = resolve(s, this.checker);
        for (const d of new Set([...s.declarations ?? [], ...target.declarations ?? []])) {
          // `export * as orders from "./orders"` offers what that module exports.
          if (ts.isSourceFile(d)) open.push(target);
          else if (!ts.isExportSpecifier(d) && !ts.isNamespaceExport(d)) {
            const place = this.place(d);
            if (place && place.key !== MODULE_KEY) places.set(`${place.path}\0${place.key}`, { path: place.path, key: place.key });
          }
        }
      }
    }
    return [...places.values()];
  }

  private place(declaration: ts.Node): Target | undefined {
    const file = declaration.getSourceFile();
    const path = this.pathOf(file);
    if (path === undefined) return undefined;
    const vue = this.vue && isVue(file.fileName) ? vueSourceOf(file, this.vue) : undefined;
    if (vue) return vue.place(declaration, path);
    // A `@typedef` describes a type of the file, though the compiler hangs the comment on the declaration that follows.
    const inTypedef = ts.findAncestor(declaration, n => ts.isJSDocTypedefTag(n) || ts.isJSDocCallbackTag(n));
    const all = ownersOf(file), owner = all.around(inTypedef ? file : declaration);
    // `declare module "*.svg"` describes pictures. Whoever imports one uses the picture, not the description.
    if (/^\["[^"]*\*/.test(keyOf(owner.key))) return undefined;
    const start = constructorKey(keyOf(owner.key));
    return { path, ...owner, start: isTypeKey(owner.key) && all.has(start) ? start : undefined };
  }
}

/** Calls of Vue itself that only the compiler of Vue knows: they need no import, and lead out of the project. */
const MACROS = new Set(["defineProps", "defineEmits", "defineExpose", "defineModel", "defineOptions", "defineSlots", "withDefaults"]);

/** The name the code of the tools gives the component that a template of the options API shows. */
const CONTEXT = "__VLS_ctx";
/** What the tools wrap a name of a template expression in, so that a ref counts as its value. */
const UNWRAP = "__VLS_unwrap";

/** Where a name of a template leads: into the project, out of it, or nowhere that could be found. */
type Lead = "project" | "outside" | "other";

const TEMPLATE_OWNER: Owner = { key: memberKey(topKey(TEMPLATE)), holder: MODULE_KEY };

/**
 * A Vue file as it was written, beside the code the compiler reads for it: a position of that code leads back to the file,
 * and what belongs where is read from its scripts (read.ts, readVueFile), as reading did. A position in the template
 * belongs to `~template`. What the tools write for their own needs has no counterpart and says nothing.
 */
class VueSource {
  readonly generated: Generated;
  readonly script: ts.SourceFile;
  readonly owners: Owners;
  private readonly lines: Lines;
  private readonly template: TemplateParts | undefined;
  /** The component is written with options: the types of vue tell what its template and `this` name. */
  private readonly options: boolean;
  /** What each element and directive of the template leads to, by where its name starts. */
  private readonly leads = new Map<number, Lead>();
  private readonly names = { project: 0, local: 0, other: 0 };

  constructor(generated: Generated, path: string, vue: VueFiles) {
    this.generated = generated;
    this.script = scriptOf(path, readSfc(generated.source));
    this.owners = new Owners(this.script);
    this.lines = new Lines(generated.source);
    this.template = vue.template(path);
    this.options = this.script.statements.some(s => ts.isExportAssignment(s) && componentOptions(s) !== undefined);
  }

  /** The declaration of the model around a position of the code, or nothing where the code is the tools' own. */
  ownerAt(position: number): Owner | undefined {
    const at = this.generated.back(position);
    return at === undefined ? undefined : this.ownerOf(at);
  }

  private ownerOf(at: number): Owner {
    return this.isInTemplate(at) ? TEMPLATE_OWNER : this.owners.aroundPosition(this.script, at);
  }

  private isInTemplate(at: number): boolean {
    return this.template !== undefined && at >= this.template.start && at < this.template.end;
  }

  /** A declaration without a counterpart in the file, as the default export the tools make, is the module. */
  place(declaration: ts.Node, path: string): Target {
    const file = declaration.getSourceFile();
    const name = ts.isSourceFile(declaration) ? undefined : (declaration as ts.NamedDeclaration).name ?? declaration;
    const owner = (name && this.ownerAt(name.getStart(file))) ?? { key: MODULE_KEY, holder: MODULE_KEY };
    const start = constructorKey(keyOf(owner.key));
    return { path, ...owner, start: isTypeKey(owner.key) && this.owners.has(start) ? start : undefined };
  }

  /** Owner and line of the code of the tools, from the file. A place of the file counts once, however often the tools repeat it. */
  written(file: ts.SourceFile): Written {
    // `{ active }` in a template is `{ active: __VLS_unwrap(active, …) }`: a key and a name at the same place both count.
    const counted = new Set<number>(), keys = new Set<number>();
    return {
      owner: node => {
        const position = node.getStart(file);
        // In TSX the tools name an element as a statement of its own, marked for completion only.
        const at = this.generated.back(position) ?? (ts.isIdentifier(node) ? this.elementAt(position) : undefined);
        if (at === undefined) return undefined;
        if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
          const { source } = this.generated;
          const seen = ts.isPropertyAssignment(node.parent) && node.parent.name === node ? keys : counted;
          // The name in a closing tag is the element of the opening one.
          if (seen.has(at) || source[at - 1] === "/" && source[at - 2] === "<") return undefined;
          // A name of the tools can stand at the start of what leads to a written one: `__VLS_ctx` in `__VLS_ctx.save`.
          if (!source.startsWith(node.text, at) && source[at - 1] !== "<" && !(source.startsWith("v-", at) && node.text.startsWith("v"))) return undefined;
          seen.add(at);
        }
        return this.ownerOf(at);
      },
      line: node => this.lines.of(this.firstWritten(node, file) ?? 0),
    };
  }

  /** The name of an element of the template that stands at a position of the code. */
  private elementAt(position: number): number | undefined {
    const at = this.generated.back(position, true);
    return at !== undefined && this.isInTemplate(at) && this.generated.source[at - 1] === "<" ? at : undefined;
  }

  /** Whether the name of an import is what `<script src>` names: the block is that import. */
  isScriptSource(specifier: ts.Node): boolean {
    const at = this.generated.back(specifier.getStart(specifier.getSourceFile()) + 1, true);
    return at !== undefined && !this.isInTemplate(at) && /\bsrc\s*=\s*["'][^"']*$/.test(this.generated.source.slice(Math.max(0, at - 300), at));
  }

  /** Where in the file the node, or the first of its parts that has a counterpart, comes from. */
  private firstWritten(node: ts.Node, file: ts.SourceFile): number | undefined {
    const at = this.generated.back(node.getStart(file));
    if (at !== undefined) return at;
    return ts.forEachChild(node, child => this.firstWritten(child, file));
  }

  /** Whether a name stands for an element of the template. */
  isElement(n: ts.Node): boolean {
    const position = n.getStart(n.getSourceFile());
    const at = this.generated.back(position) ?? this.elementAt(position);
    return at !== undefined && this.isInTemplate(at) && this.generated.source[at - 1] === "<";
  }

  /** Whether a name of a template is called: the tools write `total()` as `__VLS_unwrap(total, …)[0]()`. */
  isCalled(n: ts.Node): boolean {
    const unwrap = n.parent;
    if (!ts.isCallExpression(unwrap) || unwrap.arguments[0] !== n || !ts.isIdentifier(unwrap.expression) || unwrap.expression.text !== UNWRAP) return false;
    const taken = unwrap.parent;
    return ts.isElementAccessExpression(taken) && taken.expression === unwrap && ts.isCallExpression(taken.parent) && taken.parent.expression === taken;
  }

  /**
   * Takes what a name of the file stands for, and gives what counts: a name the template declares itself (`v-for`, the
   * properties of a slot) is local; a member of a component written with options, which only the types of vue tell, is
   * found by its name; a macro of Vue leads out. What a template names is counted.
   */
  seen(n: ts.Node, symbol: ts.Symbol | undefined, meaning: Meaning, checker: ts.TypeChecker, path: string, meaningOf: (s: ts.Symbol) => Meaning): Meaning | "local" {
    const file = n.getSourceFile();
    const position = n.getStart(file);
    const at = this.generated.back(position) ?? this.elementAt(position);
    if (at === undefined || !ts.isIdentifier(n)) return meaning;
    const inTemplate = this.isInTemplate(at);
    if (inTemplate && symbol && this.isDeclaredInTemplate(symbol, file)) {
      this.names.local++;
      return "local";
    }
    // Without the types of vue the instance of the component is the code of the tools, which leads to the module.
    const isNothing = !Array.isArray(meaning) || meaning.every(m => m.path === path && m.key === MODULE_KEY);
    if (isNothing && this.options) meaning = this.ofOptions(n, at, path, checker, meaningOf) ?? meaning;
    if (meaning === undefined && MACROS.has(n.text) && ts.isCallExpression(n.parent) && n.parent.expression === n) meaning = "outside";
    if (inTemplate) {
      const lead: Lead = Array.isArray(meaning) ? "project" : meaning === "outside" ? "outside" : "other";
      const { source } = this.generated;
      if (source[at - 1] === "<" || source.startsWith("v-", at)) this.leads.set(at, lead);
      else this.names[lead === "outside" ? "other" : lead]++;
    }
    return meaning;
  }

  private isDeclaredInTemplate(symbol: ts.Symbol, file: ts.SourceFile): boolean {
    const all = symbol.declarations ?? [];
    return all.length > 0 && all.every(d => {
      if (d.getSourceFile() !== file) return false;
      const at = this.generated.back(((d as ts.NamedDeclaration).name ?? d).getStart(file));
      return at !== undefined && this.isInTemplate(at);
    });
  }

  /**
   * What a name stands for in a component written with options, where the types of vue are not there to tell: a member of the
   * module by its name (`this.save()`, `{{ total }}`), or a component that `components` names for an element.
   */
  private ofOptions(n: ts.Identifier, at: number, path: string, checker: ts.TypeChecker, meaningOf: (s: ts.Symbol) => Meaning): Meaning {
    const p = n.parent;
    const isOnInstance = ts.isPropertyAccessExpression(p) && p.name === n && (p.expression.kind === K.ThisKeyword || ts.isIdentifier(p.expression) && p.expression.text === CONTEXT);
    const key = memberKey(topKey(n.text));
    if (isOnInstance && this.owners.has(key)) return [{ path, key, holder: MODULE_KEY, start: undefined }];
    if (this.generated.source[at - 1] !== "<") return undefined;
    const tag = /^[\w-]+/.exec(this.generated.source.slice(at, at + 200))?.[0] ?? "";
    const { shared } = loadVue();
    const names = new Set([tag, shared.camelize(tag), shared.capitalize(shared.camelize(tag))]);
    for (const option of this.componentsOption(n.getSourceFile())) {
      const entry = option.properties.find(e => e.name !== undefined && (ts.isIdentifier(e.name) || ts.isStringLiteral(e.name)) && names.has(e.name.text));
      const symbol = entry && (ts.isShorthandPropertyAssignment(entry) ? checker.getShorthandAssignmentValueSymbol(entry) : ts.isPropertyAssignment(entry) ? checker.getSymbolAtLocation(entry.initializer) : undefined);
      if (symbol) return meaningOf(symbol);
    }
    return undefined;
  }

  /** The `components` objects of the options, as the code of the tools holds them. */
  private componentsOption(file: ts.SourceFile): ts.ObjectLiteralExpression[] {
    const found: ts.ObjectLiteralExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "components" && ts.isObjectLiteralExpression(node.initializer)) found.push(node.initializer);
      else ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }

  /** What the template named, by where it leads; nothing without a template that was read. */
  markup(): Markup | undefined {
    if (!this.template) return undefined;
    const components = { project: 0, ambiguous: 0, other: 0, outside: 0 }, directives = { project: 0, ambiguous: 0, other: 0 };
    for (const at of this.template.components) components[this.leads.get(at) ?? "other"]++;
    for (const at of this.template.directives) {
      const lead = this.leads.get(at) ?? "other";
      directives[lead === "outside" ? "other" : lead]++;
    }
    return { components, directives, pipes: { project: 0, other: 0 }, names: { ...this.names } };
  }
}

const vueSources = new WeakMap<ts.SourceFile, VueSource | undefined>();

function vueSourceOf(file: ts.SourceFile, vue: VueFiles): VueSource | undefined {
  if (!vueSources.has(file)) {
    const generated = vue.generated(file.fileName);
    vueSources.set(file, generated && new VueSource(generated, file.fileName, vue));
  }
  return vueSources.get(file);
}

/** Files are shared between programs, and so is what belongs where in them. */
const owners = new WeakMap<ts.SourceFile, Owners>();

function ownersOf(file: ts.SourceFile): Owners {
  let found = owners.get(file);
  if (!found) owners.set(file, found = new Owners(file));
  return found;
}

/**
 * Where a piece of code stands in what was written: the declaration of the model it belongs to, and its line. Reading asks
 * these two and nothing else, so that a file whose code the compiler sees in another form can answer from its source.
 */
export interface Written {
  /**
   * The declaration that holds the node; `around` is the one that holds its parent. Nothing where the node has no
   * counterpart in what was written: code a tool made for its own needs, or a name it repeats. Such a node says nothing;
   * what is inside it can.
   */
  owner(node: ts.Node, around: Owner): Owner | undefined;
  /** The line of the node in the file, from 1. */
  line(node: ts.Node): number;
}

/** A file as it was written: its own syntax tells both. */
function written(file: ts.SourceFile, owners: Owners): Written {
  return {
    owner: (node, around) => owners.at(node) ?? around,
    line: node => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
  };
}

/** More scripts than these do not declare one thing together. */
const MANY = 10;
/** Whether more declare a name. */
const crowded = new WeakMap<ts.Symbol, boolean>();

/** Nodes visited, so that the clock is looked at only now and then for a sign of life. */
let visited = 0;

/** Walks through one file and collects what its names stand for. */
class Reading {
  readonly relations = new Map<string, Relation>();
  readonly calls: Calls = noCalls();
  private readonly checker: ts.TypeChecker;
  private readonly file: ts.SourceFile;
  private readonly path: string;
  private readonly place: (declaration: ts.Node) => Target | undefined;
  /** What the file declares, when it is a script. */
  private readonly script: Owners | undefined;
  private owner: Owner = { key: MODULE_KEY, holder: MODULE_KEY };
  /** What an object is expected to be, by its expression. */
  private readonly expected = new Map<ts.Node, ts.Type[]>();
  /** Finds the places that send an HTTP request; absent where only names are asked for. */
  http: HttpCalls | undefined;
  private readonly written: Written;
  /** Whether the node being visited stands in what was written. */
  private isWritten = true;
  /** A Vue file: what its template names, and what only the tools see of its component. */
  private readonly vue: VueSource | undefined;
  private readonly collect: Collect | undefined;
  /** The node being visited: where a relation is found. */
  private at: ts.Node | undefined;

  constructor(checker: ts.TypeChecker, file: ts.SourceFile, path: string, place: (declaration: ts.Node) => Target | undefined, script: Owners | undefined, written: Written, vue?: VueSource, collect?: Collect) {
    this.checker = checker;
    this.file = file;
    this.path = path;
    this.place = place;
    this.script = script;
    this.written = written;
    this.vue = vue;
    this.collect = collect;
  }

  /** The line of a node in the file as it was written, from 1. */
  line(node: ts.Node): number {
    return this.written.line(node);
  }

  /** Walks through the whole file. What is added afterwards has no place in its code. */
  read(file: ts.SourceFile, around: Owner): void {
    this.visit(file, around);
    this.at = undefined;
  }

  private visit(node: ts.Node, around: Owner): void {
    if ((++visited & 255) === 0) pulse();
    const found = this.written.owner(node, around);
    const owner = found ?? around;
    this.owner = owner;
    this.at = node;
    this.isWritten = found !== undefined;
    switch (node.kind) {
      case K.ImportDeclaration:
        // What is imported counts where it is used. `import "./polyfill"` is all there is to say.
        if (this.isWritten && !(node as ts.ImportDeclaration).importClause) this.module((node as ts.ImportDeclaration).moduleSpecifier);
        // `<script src>` of a Vue file: the tools import what it names, and nothing uses it by name.
        else if (this.vue?.isScriptSource((node as ts.ImportDeclaration).moduleSpecifier)) this.module((node as ts.ImportDeclaration).moduleSpecifier);
        return;
      case K.ImportEqualsDeclaration: case K.ExportDeclaration: case K.NamespaceExportDeclaration: case K.JsxClosingElement: case K.MetaProperty:
        return;
      case K.ExportAssignment:
        if (ts.isIdentifier((node as ts.ExportAssignment).expression)) return;
        break;
      case K.CallExpression: {
        // Code the tools made of a Vue file sends nothing of its own.
        if (this.isWritten) this.http?.at(node as ts.CallExpression, owner);
        const { expression, arguments: [name] } = node as ts.CallExpression;
        if (isLoading(node as ts.CallExpression)) {
          if (this.isWritten && !isImportLine(node as ts.CallExpression)) this.module(name!);
          return;
        }
        if (!this.isWritten) break;
        if (expression.kind === K.SuperKeyword) this.name(expression, "call");
        else this.unnamed(expression);
        break;
      }
      case K.NewExpression:
        if (!this.isWritten) break;
        this.http?.at(node as ts.NewExpression, owner);
        this.unnamed((node as ts.NewExpression).expression);
        break;
      case K.ImportType: {
        const { argument, qualifier } = node as ts.ImportTypeNode;
        if (!qualifier && ts.isLiteralTypeNode(argument)) this.module(argument.literal);
        break;
      }
      case K.Identifier: case K.PrivateIdentifier:
        if (this.isWritten) this.identifier(node as ts.Identifier | ts.PrivateIdentifier);
        return;
      case K.StringLiteral: case K.NoSubstitutionTemplateLiteral: case K.NumericLiteral:
        if (!this.isWritten) return;
        if (ts.isPropertyAssignment(node.parent) && node.parent.name === node) this.property(node.parent.parent, (node as ts.LiteralLikeNode).text);
        // order["total"] and Order["total"]
        if (ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node
          || ts.isLiteralTypeNode(node.parent) && ts.isIndexedAccessTypeNode(node.parent.parent) && node.parent.parent.indexType === node.parent) this.name(node, kindOf(node));
        return;
    }
    // Comments of a TypeScript file are not parsed. In JavaScript they hold the types.
    for (const doc of (node as { jsDoc?: ts.JSDoc[] }).jsDoc ?? []) for (const tag of doc.tags ?? []) {
      const type = (tag as ts.JSDocTypeTag).typeExpression as ts.Node | undefined
        ?? (ts.isJSDocImplementsTag(tag) ? tag.class : undefined);
      if (type) this.visit(type, owner);
    }
    ts.forEachChild(node, child => this.visit(child, owner));
  }

  private identifier(n: ts.Identifier | ts.PrivateIdentifier): void {
    const p = n.parent;
    if (ts.isJsxNamespacedName(p) || isTag(n) && /^[a-z]|-/.test(n.text)) return;
    if (ts.isShorthandPropertyAssignment(p) && p.name === n) {
      this.add(this.meaning(this.checker.getShorthandAssignmentValueSymbol(p), false), "use");
      this.property(p.parent, n.text);
    } else if (ts.isJsxAttribute(p) && p.name === n) this.property(p.parent, n.text);
    else if (ts.isObjectLiteralElementLike(p) && p.name === n) this.property(p.parent as ts.ObjectLiteralExpression, n.text);
    else if (ts.isBindingElement(p) && p.name === n) {
      // const { total } = order
      if (ts.isObjectBindingPattern(p.parent) && !p.propertyName && !p.dotDotDotToken && !isImported(p)) {
        this.add(this.meaning(this.checker.getTypeAtLocation(p.parent).getProperty(n.text), false), "use");
      }
    } else if ((p as { name?: ts.Node }).name !== n || ts.isPropertyAccessExpression(p)) this.name(n, kindOf(n));
  }

  /** A name that stands for something declared elsewhere. */
  private name(n: ts.Node, kind: RelationKind): void {
    const symbol = this.checker.getSymbolAtLocation(n);
    let meaning = this.ownName(n, symbol) ?? this.meaning(symbol, kind === "inherit" || ts.isPartOfTypeNode(n));
    if (this.vue) {
      // What the code of the tools hides: an element of a template is called, as in JSX.
      if (this.vue.isElement(n) || this.vue.isCalled(n)) kind = "call";
      const seen = this.vue.seen(n, symbol, meaning, this.checker, this.path, s => this.meaning(s, false));
      if (seen === "local") return;
      meaning = seen;
    }
    if (kind === "call") this.calls[Array.isArray(meaning) ? (isLocal(symbol, this.checker) ? "local" : "project") : meaning ?? this.why(n, symbol)]++;
    if (!Array.isArray(meaning)) return;
    // In `Cart.empty()` the code says one thing, not two: it calls `empty`. And whatever files a namespace is spread over, only
    // the one that holds what is taken from it is meant.
    const next = continuation(n);
    const taken = next && this.checker.getSymbolAtLocation(next);
    const then = next && this.meaning(taken, ts.isPartOfTypeNode(next));
    // `userService.load()` with `{ load }` in the object calls `load`: the object only names it, as a list of exports does.
    // When `load` lies outside, in a library or a package that is not installed, the object is what the code is seen to use.
    const through = Array.isArray(then) && taken!.valueDeclaration && isReference(taken!.valueDeclaration) ? this.place(taken!.valueDeclaration) : undefined;
    if (through && meaning.every(m => m.path === through.path && m.key === through.key)) return;
    if (Array.isArray(then) && (isNamespaceOf(symbol, taken, this.checker) || meaning.every(m => then.some(t => t.path === m.path && (t.key === m.key || t.holder === m.key))))) return;
    this.add(meaning, kind);
  }

  /** Why a call by a name leads nowhere. */
  private why(n: ts.Node, symbol: ts.Symbol | undefined): "untyped" | "missing" | "computed" {
    if (ts.isElementAccessExpression(n.parent) && n.parent.argumentExpression === n) return "computed";
    // A name imported from a package that is not installed, or what is taken from it.
    let root: ts.Node = n;
    if (isSecond(root)) root = root.parent;
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isParenthesizedExpression(root) || ts.isNonNullExpression(root)) root = root.expression;
    const first = root === n ? symbol : ts.isIdentifier(root) ? this.checker.getSymbolAtLocation(root) : undefined;
    return first && first.flags & F.Alias && this.checker.isUnknownSymbol(this.checker.getAliasedSymbol(first)) ? "missing" : "untyped";
  }

  /**
   * A call that no name leads to: `table[key]()`, `make()()`, `(() => {})()`. A key of known strings, as in `table[kind]()`
   * with `kind: "add" | "remove"`, leads to each of them.
   */
  private unnamed(expression: ts.Expression): void {
    const callee = bare(expression);
    if (ts.isIdentifier(callee) || ts.isPrivateIdentifier(callee) || ts.isPropertyAccessExpression(callee) || callee.kind === K.SuperKeyword || callee.kind === K.ImportKeyword
      || ts.isElementAccessExpression(callee) && isLiteralKey(callee.argumentExpression)) return;
    if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) {
      this.calls.local++;
      return;
    }
    if (!ts.isElementAccessExpression(callee)) {
      this.calls.result++;
      return;
    }
    const key = this.checker.getTypeAtLocation(callee.argumentExpression);
    const keys = (key.isUnion() ? key.types : [key]).map(t => (t.isStringLiteral() || t.isNumberLiteral() ? String(t.value) : undefined));
    const object = this.checker.getTypeAtLocation(callee.expression);
    const found = keys.every(k => k !== undefined) ? keys.map(k => object.getProperty(k!)) : [];
    if (found.length === 0 || found.some(s => s === undefined)) {
      this.calls.computed++;
      return;
    }
    const meanings = found.map(s => this.meaning(s, false));
    for (const m of meanings) this.add(m, "call");
    this.calls[meanings.some(Array.isArray) ? "project" : meanings.some(m => m === "outside") ? "outside" : "computed"]++;
  }

  /**
   * For the compiler all scripts, files without import and export, share their names, with the browser too: when two of them
   * declare `root`, only one counts. But most of them never run together, so a name that the file itself declares is meant.
   */
  private ownName(n: ts.Node, symbol: ts.Symbol | undefined): Target[] | undefined {
    if (!this.script || !ts.isIdentifier(n) || isSecond(n)) return undefined;
    const file = n.getSourceFile(), isHere = (d: ts.Declaration) => d.getSourceFile() === file;
    const key = [memberKey(topKey(n.text)), typeKey(topKey(n.text))].find(k => this.script!.has(k));
    const declarations = symbol?.declarations ?? [];
    // Declared here only: it may as well be a parameter of the same name. Types of one name add up.
    if (key === undefined || declarations.some(isHere) && (isTypeKey(key) || declarations.every(isHere))) return undefined;
    const start = constructorKey(topKey(n.text));
    return [{ path: this.path, key, holder: MODULE_KEY, start: isTypeKey(key) && this.script.has(start) ? start : undefined }];
  }

  /** A property that an object literal or a JSX element fills. */
  private property(object: ts.ObjectLiteralExpression | ts.JsxAttributes, name: string): void {
    const found = this.expectedTypes(object).map(t => t.getProperty(name)).filter(s => s !== undefined);
    this.add(found.flatMap(s => {
      const meaning = this.meaning(s, false);
      return Array.isArray(meaning) ? meaning : [];
    }), "use");
  }

  private expectedTypes(object: ts.ObjectLiteralExpression | ts.JsxAttributes): ts.Type[] {
    let types = this.expected.get(object);
    if (!types) {
      const type = this.checker.getContextualType(object);
      types = !type ? [] : type.isUnion() ? type.types.filter(t => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))) : [type];
      if (types.length > 1) {
        // Of the variants of a union, those that this object can be.
        const own = this.checker.getTypeAtLocation(object);
        const fitting = types.filter(t => this.checker.isTypeAssignableTo(own, t));
        if (fitting.length > 0) types = fitting;
      }
      this.expected.set(object, types);
    }
    return types;
  }

  private module(name: ts.Node): void {
    const meaning = this.meaning(this.checker.getSymbolAtLocation(name), false);
    // With `declare module "some-lib"` the name leads to a description of something outside.
    if (Array.isArray(meaning)) this.add(meaning.filter(m => m.key === MODULE_KEY), "use");
  }

  /** What a symbol stands for, as a value. */
  meaningOf(symbol: ts.Symbol): Meaning {
    return this.meaning(symbol, false);
  }

  private meaning(symbol: ts.Symbol | undefined, asType: boolean): Meaning {
    symbol &&= resolve(symbol, this.checker);
    if (!symbol || this.checker.isUnknownSymbol(symbol)) return undefined;
    const symbols = parts(symbol);
    let declarations = [...new Set(symbols.flatMap(s => this.declarations(s)))].filter(d => !this.isGuess(d));
    if (declarations.length === 0) return undefined;
    const types = asType ? declarations.filter(isType) : [];
    if (types.length > 0) declarations = types;
    else if (symbols.every(s => s.valueDeclaration && declarations.includes(s.valueDeclaration))) declarations = symbols.map(s => s.valueDeclaration!);
    const places = new Map<string, Target>();
    for (const d of declarations) {
      const place = this.place(d);
      if (place) places.set(`${place.path}\0${place.key}`, place);
      // A type of a library stays one, even where our code adds to it.
      else if (types.length > 0) return "outside";
    }
    return places.size > 0 ? [...places.values()] : "outside";
  }

  /**
   * The compiler adds up what scripts declare under one name. Where many do, in a folder of examples or tests, they have
   * nothing to do with each other, and there is no telling which one is meant unless the file has its own. Libraries do it
   * on purpose.
   */
  private declarations(symbol: ts.Symbol): ts.Declaration[] {
    const all = symbol.declarations ?? [];
    if (all.length <= MANY) return all;
    let isShared = crowded.get(symbol);
    if (isShared === undefined) crowded.set(symbol, isShared = new Set(all.filter(d => this.place(d)).map(d => d.getSourceFile()).filter(f => !isModule(f))).size > MANY);
    return isShared ? all.filter(d => d.getSourceFile() === this.file) : all;
  }

  /**
   * `process.exitCode = 1` in JavaScript makes the compiler take `process` and `exitCode` as declared here, when nothing
   * else declares `process`.
   */
  private isGuess(declaration: ts.Declaration): boolean {
    let n: ts.Node = declaration;
    while (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) n = n.expression;
    if (!ts.isIdentifier(n) || n !== declaration && (n.text === "exports" || n.text === "module")) return false;
    return n === declaration || (this.checker.getSymbolAtLocation(n)?.declarations ?? []).every(d => ts.isIdentifier(d));
  }

  /**
   * `from`: the place the code stands in; the declaration around what is visited, unless a template says otherwise. `line`:
   * where, in the file as it was written; the line of what is visited, unless a template says otherwise.
   */
  add(meaning: Meaning, kind: RelationKind, from = this.owner.key, given?: number): void {
    if (!Array.isArray(meaning) || meaning.length === 0) return;
    const line = given ?? (this.at && this.line(this.at));
    // A template tells its places itself.
    if (this.collect && given === undefined && line !== undefined) this.collect(from, meaning, kind, line);
    for (const { path, key: named, start } of meaning) {
      const key = kind === "call" && start !== undefined ? start : named;
      const how = kind === "inherit" && isMemberKey(key) ? "use" : kind;
      const id = `${from}\0${path}\0${key}\0${how}`;
      let known = this.relations.get(id);
      if (known) known.count++;
      else this.relations.set(id, known = { from, to: { path, key }, kind: how, count: 1 });
      if (line !== undefined) addLine(known.lines ??= [], line);
    }
  }
}

/** Adds a line to distinct lines in ascending order, of which the first MAX_LINES are kept. Code is mostly read in order. */
function addLine(lines: number[], line: number): void {
  let i = lines.length;
  while (i > 0 && lines[i - 1]! > line) i--;
  if (i > 0 && lines[i - 1] === line || i >= MAX_LINES) return;
  lines.splice(i, 0, line);
  if (lines.length > MAX_LINES) lines.pop();
}

function kindOf(n: ts.Node): RelationKind {
  let x: ts.Node = n;
  // In `table[key]()` the key is used, not called: what is called is in the table.
  if (ts.isPropertyAccessExpression(x.parent) && x.parent.name === x || ts.isElementAccessExpression(x.parent) && x.parent.argumentExpression === x && isLiteralKey(x)) x = x.parent;
  if (ts.isExpressionWithTypeArguments(x.parent) && x.parent.expression === x && (ts.isHeritageClause(x.parent.parent) || ts.isJSDocImplementsTag(x.parent.parent))) return "inherit";
  while (isWrapping(x.parent)) x = x.parent;
  const p = x.parent;
  const isCalled = (ts.isCallExpression(p) || ts.isNewExpression(p) || ts.isDecorator(p)) && p.expression === x
    || ts.isTaggedTemplateExpression(p) && p.tag === x || isTag(x);
  return isCalled ? "call" : "use";
}

/** What only wraps an expression for the compiler: `(f)`, `f!`, `f<T>`, `f as F`, `f satisfies F`. */
function isWrapping(n: ts.Node): boolean {
  return ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isExpressionWithTypeArguments(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n);
}

/** The expression inside what only wraps it. */
function bare(n: ts.Expression): ts.Expression {
  while (isWrapping(n)) n = (n as ts.ParenthesizedExpression).expression;
  return n;
}

/** `"total"` in `order["total"]`. */
function isLiteralKey(n: ts.Node): boolean {
  return n.kind === K.StringLiteral || n.kind === K.NoSubstitutionTemplateLiteral || n.kind === K.NumericLiteral;
}

/** A parameter, or what a function declares inside: calling it stays inside the declaration that holds it. */
function isLocal(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): boolean {
  const all = (symbol && resolve(symbol, checker).declarations) ?? [];
  return all.length > 0 && all.every(d => {
    const around = ts.findAncestor(d.parent, a => ts.isSourceFile(a) || ts.isFunctionLike(a) || ts.isClassStaticBlockDeclaration(a));
    return around !== undefined && !ts.isSourceFile(around);
  });
}

function isTag(n: ts.Node): boolean {
  return (ts.isJsxOpeningElement(n.parent) || ts.isJsxSelfClosingElement(n.parent)) && n.parent.tagName === n;
}

/** `empty` in `Cart.empty`. */
function isSecond(n: ts.Node): boolean {
  return ts.isPropertyAccessExpression(n.parent) && n.parent.name === n || ts.isQualifiedName(n.parent) && n.parent.right === n;
}

/** The name that follows a name: `empty` after `Cart` in `Cart.empty`. */
function continuation(n: ts.Node): ts.Node | undefined {
  const x = isSecond(n) ? n.parent : n;
  const p = x.parent;
  if (ts.isPropertyAccessExpression(p) && p.expression === x) return p.name;
  if (ts.isElementAccessExpression(p) && p.expression === x && ts.isStringLiteralLike(p.argumentExpression)) return p.argumentExpression;
  return ts.isQualifiedName(p) && p.left === x ? p.right : undefined;
}

/** `import("./page")` and `require("./page")`. */
function isLoading({ expression, arguments: [name] }: ts.CallExpression): boolean {
  return name !== undefined && ts.isStringLiteralLike(name)
    && (expression.kind === K.ImportKeyword || ts.isIdentifier(expression) && expression.text === "require");
}

/** `Cart` in `const { Cart } = require("./cart")`. */
function isImported(element: ts.BindingElement): boolean {
  const from = element.parent.parent;
  return ts.isVariableDeclaration(from) && from.initializer !== undefined && ts.isCallExpression(from.initializer) && isLoading(from.initializer) && isImportLine(from.initializer);
}

/** `const cart = require("./cart")` at the top of a file says no more than `import cart from "./cart"`. */
function isImportLine(call: ts.CallExpression): boolean {
  const d = call.parent;
  return ts.isVariableDeclaration(d) && d.initializer === call && ts.isVariableStatement(d.parent.parent) && ts.isSourceFile(d.parent.parent.parent)
    && call.expression.kind !== K.ImportKeyword && isJavaScript(call.getSourceFile().fileName);
}

/**
 * What a name stands for in the end, behind imports, behind `module.exports = { Cart }`, which is a list of exports, and behind
 * an entry of an object that names what stays (`isReference`, `stays`).
 */
function resolve(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Symbol {
  // The first entry on the way that only names something: where the name stops when what it names is a value that may change.
  let entry: ts.Symbol | undefined;
  // Two files can pass a name to each other for ever.
  for (let i = 0; i < 100; i++) {
    const d = symbol.flags & F.Alias ? undefined : symbol.valueDeclaration;
    const list = d !== undefined && isExportList(d.parent), reference = d !== undefined && !list && isReference(d);
    const next = symbol.flags & F.Alias ? checker.getAliasedSymbol(symbol)
      : !list && !reference ? undefined
      : ts.isShorthandPropertyAssignment(d!) ? checker.getShorthandAssignmentValueSymbol(d)
      : ts.isPropertyAssignment(d!) && isName(d.initializer) ? named(d.initializer, checker) : undefined;
    if (!next) break;
    // In a list of exports a name is the export itself; `http.get` there, as any entry of an object, only names.
    if (reference || list && ts.isPropertyAssignment(d!) && !ts.isIdentifier(d.initializer)) entry ??= symbol;
    symbol = next;
  }
  return entry && !stays(symbol, checker) ? entry : symbol;
}

/**
 * Whether `symbol` is a namespace and `taken` comes out of it. A namespace can share its name with a value: in `Client.use()`
 * with `const Client = service()` and `namespace Client { interface Options {} }` the value is meant.
 */
function isNamespaceOf(symbol: ts.Symbol | undefined, taken: ts.Symbol | undefined, checker: ts.TypeChecker): boolean {
  const whole = symbol && resolve(symbol, checker), all = whole?.declarations ?? [];
  return all.some(d => ts.isModuleDeclaration(d)) && (all.every(d => ts.isModuleDeclaration(d)) || taken !== undefined && whole!.exports?.has(taken.escapedName) === true);
}

/** The object in `module.exports = {}`, also behind `exports =`, in JavaScript, and in `export = {}` in TypeScript. */
function isExportList(n: ts.Node | undefined): boolean {
  if (n === undefined || !ts.isObjectLiteralExpression(n)) return false;
  const p = n.parent;
  return ts.isExportAssignment(p) && p.isExportEquals
    || ts.isBinaryExpression(p) && p.right === n && /^(module\.)?exports$/.test(p.left.getText()) && isJavaScript(n.getSourceFile().fileName);
}

/**
 * `load`, `load: loadUser` and `get: http.get` in an object at the top of a module, a type of the model or a constant of
 * data: they name something declared elsewhere. The name leads there only when that stays (`stays`).
 */
function isReference(d: ts.Declaration): boolean {
  return (ts.isShorthandPropertyAssignment(d) || ts.isPropertyAssignment(d) && isName(d.initializer))
    && ts.isObjectLiteralExpression(d.parent) && isTopObject(d.parent);
}

/** `loadUser` and `http.get`: names alone, without `this`, a call or brackets on the way. */
function isName(e: ts.Expression): e is ts.EntityNameExpression {
  return ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name) && isName(e.expression);
}

/** What `loadUser` or `http.get` names. */
function named(e: ts.EntityNameExpression, checker: ts.TypeChecker): ts.Symbol | undefined {
  return checker.getSymbolAtLocation(ts.isIdentifier(e) ? e : e.name);
}

/**
 * Whether an entry of an object that names `symbol` leads there: a function, a class, a namespace or module, an object with
 * code at the top of a module, which is a type of the model. Any other value, as in `{ state: initial }` or
 * `{ state: State.Initial }`, is what the object starts with, and code may change it. What lies in a package that is not
 * installed cannot be known, nor can a value of type any; they count as staying. An object written there decides by itself,
 * also as `const x: any = { … }`.
 */
function stays(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  if (checker.isUnknownSymbol(symbol) || symbol.flags & (F.Function | F.Class | F.Method | F.Module)) return true;
  const d = symbol.valueDeclaration;
  if (!d || !(symbol.flags & (F.Variable | F.Property)) && !ts.isExportAssignment(d)) return false;
  if (ts.isVariableDeclaration(d) && !(ts.isVariableDeclarationList(d.parent) && isPlainConst(d.parent))) return false;
  // An object written there decides by itself, whatever its declared type: with code at the top of a module it is a type.
  const value = ts.isVariableDeclaration(d) ? d.initializer : ts.isExportAssignment(d) ? d.expression : undefined;
  const object = value && objectOf(value);
  if (object) return holdingObject(value) !== undefined && isTopObject(object);
  // A value of type any, as from a package that is not installed (`createSelector(…)`), cannot be known either.
  const type = checker.getTypeOfSymbolAtLocation(symbol, d);
  return !!(type.flags & ts.TypeFlags.Any) || type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0;
}

/** A property of `A | B` is one of A and one of B. */
function parts(property: ts.Symbol): ts.Symbol[] {
  const whole = (property as { links?: { containingType?: ts.UnionOrIntersectionType } }).links?.containingType;
  if (!whole) return isFiller(property) ? [] : [property];
  return [...new Set(whole.types.flatMap(t => t.getProperty(property.name) ?? []).flatMap(parts))];
}

/**
 * When a function returns `{ error }` here and `{ data }` there, the compiler adds an empty `error` to the second. It makes
 * one for all properties of that name and takes the declaration of the first it meets, anywhere in the program.
 */
function isFiller(property: ts.Symbol): boolean {
  return (property.flags & F.Optional) !== 0 && (property.declarations ?? []).some(d => ts.isObjectLiteralElementLike(d) && ts.isObjectLiteralExpression(d.parent));
}

/** Neither a module nor CommonJS. */
function isScript(file: ts.SourceFile): boolean {
  return !file.isDeclarationFile && !isModule(file);
}

function isModule(file: ts.SourceFile): boolean {
  return ts.isExternalModule(file) || (file as { commonJsModuleIndicator?: ts.Node }).commonJsModuleIndicator !== undefined;
}

function isType(d: ts.Declaration): boolean {
  return ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassLike(d) || ts.isEnumDeclaration(d) || ts.isModuleDeclaration(d)
    || ts.isTypeParameterDeclaration(d) || ts.isJSDocTypedefTag(d) || ts.isJSDocCallbackTag(d);
}
