import ts from "typescript";
import { createHash } from "node:crypto";
import { isJavaScript as isJavaScriptFile, isVue } from "../files.ts";
import { clean, shortened, spelled } from "../text.ts";
import { Comments, isGeneratedText } from "./comments.ts";
import type { Templates } from "./companions.ts";
import type { FileFacts, MemberAccess, MemberFact, MemberKind, Span, TypeFact } from "./facts.ts";
import { innerKey, memberKeyIn, TEMPLATE, topKey } from "./keys.ts";
import { branches, countCodeLines, Lines } from "./measure.ts";
import { type AngularClass, angularClass, componentMembers, componentOptions, holdingObject, isEntryFunction, isFunction, isHook, isPlainConst, isWrapped, unwrap, type Value } from "./shapes.ts";
import type { ScriptLang, Sfc } from "./vue.ts";

/**
 * Reads the declarations of one file from its syntax alone. Names come from the written text, never from names or
 * numbers the compiler makes up, so that the same code gives the same facts on every machine, installed or not.
 */
export function readFile(path: string, text: string, hash: string, templates?: Templates): FileFacts {
  const file = ts.createSourceFile(path, text, {
    languageVersion: ts.ScriptTarget.Latest,
    jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
  // Comments above `export const a` stand before the statement, which only the parent of the declaration knows.
  }, true);
  return new Reader(file, templates).read(path, hash, true);
}

/**
 * Reads a Vue file: its scripts as one module, in the text where all else is blank, so that every line is the line of the
 * file; its template as the member `~template` (docs/mapping.md, section Vue).
 */
export function readVueFile(path: string, text: string, hash: string, sfc: Sfc): FileFacts {
  const reader = new Reader(scriptOf(path, sfc));
  const facts = reader.read(path, hash, true);
  const lines = new Lines(text);
  if (sfc.body) {
    const { start, end, complexity } = sfc.body;
    const first = lines.of(start), last = lines.of(end - 1);
    let loc = 0;
    for (let line = first; line <= last; line++) {
      if (text.slice(Math.max(start, lines.starts[line - 1]!), Math.min(end, lines.starts[line] ?? text.length)).trim() !== "") loc++;
    }
    facts.declarations.push({
      what: "member", key: topKey(TEMPLATE), name: TEMPLATE, kind: "method", nativeKind: "template", access: "private",
      exported: false, static: false, abstract: false, start: first, end: last, loc, complexity,
    });
  }
  return {
    ...facts,
    lines: lines.of(Math.max(0, text.trimEnd().length - 1)),
    syntaxErrors: facts.syntaxErrors + sfc.errors,
    ...(sfc.template === "other language" || sfc.template === "elsewhere" ? { templatesNotRead: [{ path, reason: sfc.template === "elsewhere" ? "<template src>" : "not HTML" }] } : {}),
    sfc: { setup: sfc.setup, options: reader.isComponent, template: sfc.template, ...(sfc.lang ? { lang: sfc.lang } : {}) },
  };
}

/** The scripts of a Vue file as the compiler reads them, by the language they are written in. */
export function scriptOf(path: string, sfc: Sfc, how: ts.ScriptTarget | ts.CreateSourceFileOptions = READING): ts.SourceFile {
  return ts.createSourceFile(path, sfc.script, how, true, scriptKind(sfc.lang));
}

const READING: ts.CreateSourceFileOptions = { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone };

function scriptKind(lang: ScriptLang | undefined): ts.ScriptKind {
  return lang === "tsx" ? ts.ScriptKind.TSX : lang === "jsx" ? ts.ScriptKind.JSX : lang === "js" ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

const K = ts.SyntaxKind;
const SIGNATURE_LENGTH = 160;
/** Names are short, but a text in quotes can be one too. */
const NAME_LENGTH = 200;

export type Declaration = TypeFact | MemberFact;

export class Reader {
  /** The declaration each piece of syntax became. Code that runs with the module leads to `~top`. */
  readonly nodes = new Map<ts.Node, Declaration>();
  private readonly file: ts.SourceFile;
  private readonly lines: Lines;
  /** The last line with text. */
  private readonly lastLine: number;
  private readonly lineCode: Uint32Array;
  /** Names that a statement of their own exports. */
  private readonly exported: Set<string>;
  /** `"use server"` at the top: whatever the file exports is a function that the browser can call. */
  private readonly isServerFile: boolean;
  /** Reads the templates of components; without it, they are not read. */
  private readonly templates: Templates | undefined;
  private readonly templatesNotRead: { path: string; reason: string }[] = [];
  private templateErrors = 0;
  /** A Vue file: the options of its component make the module (`component`). */
  private readonly isVue: boolean;
  /** The scripts of a Vue file give the options of its component. */
  isComponent = false;

  constructor(file: ts.SourceFile, templates?: Templates) {
    this.file = file;
    this.templates = templates;
    this.exported = exportedNames(file.statements, isJavaScript(file));
    this.isServerFile = hasDirective(file, "use server");
    this.isVue = isVue(file.fileName);
    this.lines = new Lines(file.text);
    this.lastLine = this.line(Math.max(0, file.text.trimEnd().length - 1));
    this.lineCode = countCodeLines(file, this.lines);
  }

  /** `withRemarks`: also what comments say. Who only asks where code belongs does not need it. */
  read(path: string, hash: string, withRemarks = false): FileFacts {
    const { statements } = this.file;
    const { declarations: found, top } = this.statements(statements, true);
    const declarations = found.filter(isNamed);
    if (top.length > 0) declarations.push(this.moduleBody(top));
    for (const d of declarations) if (this.exported.has(d.name)) d.exported = true;
    for (const d of declarations) setKeys(d, topKey(d.name));
    const loose = withRemarks ? new Comments(this.file, this.nodes, this.lines).read() : [];
    return {
      path,
      hash,
      lines: this.lastLine,
      declarations,
      barrel: !this.isVue && declarations.length === 0 && statements.some(isExport) && !statements.some(isSideEffectImport),
      generated: withRemarks && isGeneratedText(this.file.text),
      ...(loose.length > 0 ? { notes: loose } : {}),
      syntaxErrors: (this.file as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length + this.templateErrors,
      ...(this.templatesNotRead.length > 0 ? { templatesNotRead: this.templatesNotRead } : {}),
    };
  }

  // ---- statements ----

  private statements(list: readonly ts.Statement[], isModule: boolean): { declarations: Declaration[]; top: ts.Node[] } {
    const declarations: Declaration[] = [];
    const top: ts.Node[] = [];
    for (const s of list) {
      const exported = has(s, K.ExportKeyword);
      if (ts.isClassDeclaration(s)) {
        // Only the default export may do without a name.
        declarations.push(this.classType(s, s, s.name || has(s, K.DefaultKeyword) ? this.name(s.name) : "", exported));
      }
      else if (ts.isInterfaceDeclaration(s)) {
        declarations.push(this.type(s, this.name(s.name), "interface", exported, this.signatures(s.members), { generics: s }));
      } else if (ts.isTypeAliasDeclaration(s)) {
        const members = ts.isTypeLiteralNode(s.type) ? this.signatures(s.type.members) : [];
        declarations.push(this.type(s, this.name(s.name), "interface", exported, members, { generics: s, nativeKind: "type alias" }));
      } else if (ts.isEnumDeclaration(s)) {
        const members = s.members.map(m => this.member(m, this.name(m.name), "field", { nativeKind: "enum member", keepValue: true }));
        declarations.push(this.type(s, this.name(s.name), "enum", exported, members));
      } else if (ts.isModuleDeclaration(s)) declarations.push(this.namespace(s, exported, isAmbient(s, this.file)));
      else if (ts.isFunctionDeclaration(s)) {
        declarations.push(this.member(s, this.name(s.name), "method", { nativeKind: "function", exported, code: bodied(s) }));
      } else if (ts.isVariableStatement(s)) this.variables(s, exported, declarations, top, isModule);
      else if (ts.isExportAssignment(s) && isModule && this.isVue && componentOptions(s)) {
        declarations.push(...this.component(componentOptions(s)!));
        this.isComponent = true;
      } else if (ts.isExportAssignment(s)) {
        const value = unwrap(s.expression)!;
        const object = isModule ? holdingObject(value) : undefined;
        // `export = { load() {} }` is what `module.exports = { load() {} }` is in JavaScript: a list of the module's exports.
        if (object && s.isExportEquals) declarations.push(...this.codeOf(object, "module"));
        else if (object) declarations.push(this.objectType(s, "default", object, true));
        // `export default name` names a declaration of this file or an import; it declares nothing itself.
        else if (!ts.isIdentifier(value)) declarations.push(this.valueOf(s, s.isExportEquals ? "~export" : "default", value, "constant", true));
      } else if (isModule && !this.commonJs(s, declarations) && !isPassive(s)) top.push(s);
    }
    return { declarations, top };
  }

  private variables(s: ts.VariableStatement, exported: boolean, declarations: Declaration[], top: ts.Node[], isModule: boolean): void {
    const isConst = isConstant(s.declarationList);
    const nativeKind = isConst ? "constant" : "variable";
    // `export const `, to stand before each name of the statement.
    const prefix = this.written(s.getStart(this.file), s.declarationList.declarations.pos) + " ";
    for (const d of s.declarationList.declarations) {
      const object = isModule && isPlainConst(s.declarationList) && ts.isIdentifier(d.name) ? holdingObject(d.initializer) : undefined;
      if (object) declarations.push(this.objectType(d, this.name(d.name as ts.Identifier), object, exported));
      else if (ts.isIdentifier(d.name)) declarations.push(this.valueOf(d, this.name(d.name), unwrap(d.initializer), nativeKind, exported, prefix));
      else {
        // Each name is a declaration of its own; the value they are taken from runs once, with the module.
        for (const b of boundNames(d.name)) declarations.push(this.member(b, this.name(b.name), "field", { nativeKind, exported, signature: prefix + b.name.text }));
        top.push(d);
      }
    }
  }

  /** `exports.x = …`, `module.exports.x = …` and `module.exports = …` of a JavaScript file. */
  private commonJs(s: ts.Statement, declarations: Declaration[]): boolean {
    if (!isJavaScript(this.file)) return false;
    const found = commonJsExport(s);
    if (!found) return false;
    // `module.exports = { load() {} }` exports `load` as `exports.load = function () {}` does.
    const object = found.names.length === 1 && found.names[0]!.name === "~export" ? holdingObject(found.value) : undefined;
    if (object) declarations.push(...this.codeOf(object, "module"));
    else if (!ts.isIdentifier(found.value)) {
      for (const { name, node } of found.names) declarations.push(this.valueOf(node, name, found.value, "constant", true));
    }
    return true;
  }

  /** A name with a value: a class, a function, or anything else. */
  private valueOf(node: ts.Node, name: string, value: Value, nativeKind: string, exported: boolean, prefix = ""): Declaration {
    if (value && ts.isClassExpression(value)) return this.classType(node, value, name, exported);
    if (isFunction(value)) return this.member(node, name, "method", { nativeKind: "function", exported, code: value, prefix });
    const isAction = this.isServerFile && (exported || this.exported.has(name)) && value !== undefined && ts.isCallExpression(value);
    if (isAction || isWrapped(value) || isHook(name, value)) return this.member(node, name, "method", { nativeKind: "function", exported, code: value, value, prefix });
    return this.member(node, name, "field", { nativeKind, exported, value, prefix });
  }

  private moduleBody(top: ts.Node[]): MemberFact {
    const lines = new Set<number>();
    let start = Infinity, end = 0, complexity = 1;
    for (const node of top) {
      const span = this.span(node);
      start = Math.min(start, span.start);
      end = Math.max(end, span.end);
      complexity += branches(node);
      for (let line = span.start; line <= span.end; line++) if (this.codeLines(line, line) > 0) lines.add(line);
    }
    const fact: MemberFact = {
      what: "member", key: "", name: "~top", kind: "method", nativeKind: "module body", access: "private",
      exported: false, static: false, abstract: false, start, end, loc: lines.size, complexity,
    };
    for (const node of top) this.nodes.set(node, fact);
    return fact;
  }

  // ---- types ----

  private type(
    node: ts.Node, name: string, kind: TypeFact["kind"], exported: boolean, members: MemberFact[],
    more: { nativeKind?: string; generics?: { typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> | undefined }; types?: TypeFact[] } = {},
  ): TypeFact {
    const fact: TypeFact = {
      what: "type", key: "", name, kind, ...(more.nativeKind ? { nativeKind: more.nativeKind } : {}),
      typeParameters: more.generics?.typeParameters?.map(p => p.name.text) ?? [],
      exported, abstract: has(node, K.AbstractKeyword), ...this.span(node), members, types: more.types ?? [],
    };
    this.nodes.set(node, fact);
    return fact;
  }

  private classType(node: ts.Node, declaration: ts.ClassLikeDeclaration, name: string, exported: boolean): TypeFact {
    const fact = this.type(node, name, "class", exported, declaration.members.flatMap(m => this.classMember(m)), { generics: declaration });
    const angular = angularClass(declaration);
    if (angular) {
      const { what, selector, pipe, aliases } = angular;
      fact.angular = { what, ...(selector === undefined ? {} : { selector }), ...(pipe === undefined ? {} : { pipe }), ...(Object.keys(aliases).length > 0 ? { aliases } : {}) };
      if (this.templates && what === "component") this.template(fact, angular);
    }
    return fact;
  }

  /** The template of a component: a member `~template`, in this file or in the file it names. */
  private template(type: TypeFact, { template, templateUrl }: AngularClass): void {
    const member = (span: Span, complexity: number, errors: number, more: { in?: string } = {}) => {
      this.templateErrors += errors;
      type.members.push({
        what: "member", key: "", name: TEMPLATE, kind: "method", nativeKind: "template", access: "private",
        exported: false, static: false, abstract: false, ...span, complexity, ...more,
      });
    };
    if (template) {
      const { text } = this.file;
      const start = template.getStart(this.file) + 1, end = template.end - 1;
      const found = this.templates!.inline(text, this.file.fileName, start, end);
      if ("reason" in found) {
        this.templatesNotRead.push({ path: this.file.fileName, reason: found.reason });
        return;
      }
      const { facts } = found;
      const span = this.span(template);
      let loc = 0;
      for (let line = span.start; line <= span.end; line++) {
        const from = Math.max(start, this.lines.starts[line - 1]!), to = Math.min(end, this.lines.starts[line] ?? text.length);
        if (text.slice(from, to).trim() !== "") loc++;
      }
      member({ ...span, loc }, facts.complexity, facts.errors);
    } else if (templateUrl) {
      const found = this.templates!.file(this.file.fileName, templateUrl);
      if ("reason" in found) this.templatesNotRead.push({ path: templateUrl, reason: found.reason });
      else {
        const { companion, facts } = found;
        (type.also ??= []).push(companion);
        member(companion, facts.complexity, facts.errors, { in: companion.path });
      }
    } else if (template === false || templateUrl === false) this.templatesNotRead.push({ path: this.file.fileName, reason: "no written text" });
  }

  /** `const userService = { load() {} }`: a holder of functions, as a namespace is. */
  private objectType(node: ts.Node, name: string, object: ts.ObjectLiteralExpression, exported: boolean): TypeFact {
    return this.type(node, name, "class", exported, this.codeOf(object, "object"), { nativeKind: "object" });
  }

  /**
   * The entries of an object that are code written in place: static members of the object, or functions of the module whose
   * `module.exports` it is. Data, names of functions declared elsewhere, loaders of modules and what a spread brings are none.
   */
  private codeOf(object: ts.ObjectLiteralExpression, owner: "object" | "module"): MemberFact[] {
    const more = owner === "object" ? { static: true } : { exported: true, nativeKind: "function" };
    return object.properties.flatMap(p => {
      if (ts.isMethodDeclaration(p)) return [this.member(p, this.name(p.name), "method", { ...more, code: bodied(p) })];
      if (ts.isAccessor(p)) return [this.member(p, this.name(p.name), "property", { static: owner === "object", exported: owner === "module", code: bodied(p) })];
      const value = ts.isPropertyAssignment(p) ? unwrap(p.initializer) : undefined;
      return isEntryFunction(value) ? [this.member(p, this.name(p.name), "method", { ...more, code: value })] : [];
    });
  }

  /** The members of the module of a Vue file whose component is written as options (shapes.ts, componentOptions). */
  private component(options: ts.ObjectLiteralExpression): MemberFact[] {
    return [...componentMembers(options)].map(({ entry, place }) => {
      const code = ts.isPropertyAssignment(entry) ? unwrap(entry.initializer) : bodied(entry as ts.MethodDeclaration | ts.AccessorDeclaration);
      return this.member(entry, this.name(entry.name!), place === "computed" ? "property" : "method", { nativeKind: place, code });
    });
  }

  private namespace(node: ts.ModuleDeclaration, exported: boolean, ambient: boolean): TypeFact {
    const name = ts.isStringLiteral(node.name) ? spelled(`[${JSON.stringify(node.name.text)}]`)
      : node.flags & ts.NodeFlags.GlobalAugmentation ? "[global]" : this.name(node.name);
    const members: MemberFact[] = [];
    const types: TypeFact[] = [];
    const { body } = node;
    // `namespace A.B {}` is B inside A.
    if (body && ts.isModuleDeclaration(body)) types.push(this.namespace(body, true, ambient));
    else if (body && ts.isModuleBlock(body)) {
      for (const d of this.statements(body.statements, false).declarations) {
        // Inside `declare namespace`, everything is visible from outside without `export`.
        d.exported ||= ambient;
        if (d.what === "type") types.push(d);
        else {
          d.static = true;
          members.push(d);
        }
      }
    }
    return this.type(node, name, "class", exported, members, { nativeKind: "namespace", types });
  }

  // ---- members ----

  private member(node: ts.Node, name: string, kind: MemberKind, more: {
    nativeKind?: string; access?: MemberAccess; exported?: boolean; static?: boolean;
    /** What to measure: a function with its parameters, whose defaults can decide too. Its body ends the signature. */
    code?: ts.Node | undefined;
    /** The value of a constant: not part of the signature, unless `keepValue` says so. */
    value?: ts.Node | undefined; keepValue?: boolean;
    /** Written before the signature, or instead of it. */
    prefix?: string; signature?: string;
  } = {}): MemberFact {
    const signature = more.signature ? oneLine(more.signature) : this.signature(node, more.keepValue ? undefined : more.value ?? more.code, more.prefix);
    const fact: MemberFact = {
      what: "member", key: "", name, kind, ...(more.nativeKind ? { nativeKind: more.nativeKind } : {}),
      access: more.access ?? "public", exported: more.exported ?? false, static: more.static ?? false,
      abstract: has(node, K.AbstractKeyword), ...this.span(node),
      ...(more.code ? { complexity: 1 + branches(more.code) } : {}), ...(signature ? { signature } : {}),
    };
    this.nodes.set(node, fact);
    return fact;
  }

  private classMember(m: ts.ClassElement): MemberFact[] {
    const common = { access: accessOf(m), static: has(m, K.StaticKeyword) };
    if (ts.isConstructorDeclaration(m)) {
      const properties = m.parameters.filter(p => ts.isParameterPropertyDeclaration(p, m) && ts.isIdentifier(p.name));
      return [
        this.member(m, "constructor", "constructor", { ...common, code: bodied(m) }),
        ...properties.map(p => this.member(p, this.name(p.name as ts.Identifier), "field", { access: accessOf(p), nativeKind: "parameter property", value: p.initializer })),
      ];
    }
    if (ts.isMethodDeclaration(m)) return [this.member(m, this.name(m.name), "method", { ...common, code: bodied(m) })];
    if (ts.isAccessor(m)) return [this.member(m, this.name(m.name), "property", { ...common, code: bodied(m) })];
    if (ts.isPropertyDeclaration(m)) {
      const value = unwrap(m.initializer);
      if (isFunction(value)) return [this.member(m, this.name(m.name), "method", { ...common, code: value })];
      if (isWrapped(value)) return [this.member(m, this.name(m.name), "method", { ...common, code: value, value })];
      return [this.member(m, this.name(m.name), has(m, K.AccessorKeyword) ? "property" : "field", { ...common, value })];
    }
    if (ts.isIndexSignatureDeclaration(m)) return [this.member(m, "~index", "indexer", common)];
    if (ts.isClassStaticBlockDeclaration(m)) {
      return [this.member(m, "~static", "constructor", { access: "private", static: true, nativeKind: "static block", code: m })];
    }
    return [];
  }

  private signatures(list: readonly ts.TypeElement[]): MemberFact[] {
    return list.flatMap(m => {
      if (ts.isMethodSignature(m)) return [this.member(m, this.name(m.name), "method")];
      if (ts.isPropertySignature(m)) return [this.member(m, this.name(m.name), m.type && ts.isFunctionTypeNode(m.type) ? "method" : "property")];
      if (ts.isAccessor(m)) return [this.member(m, this.name(m.name), "property")];
      if (ts.isCallSignatureDeclaration(m)) return [this.member(m, "~call", "method", { nativeKind: "call signature" })];
      if (ts.isConstructSignatureDeclaration(m)) return [this.member(m, "~new", "constructor", { nativeKind: "construct signature" })];
      if (ts.isIndexSignatureDeclaration(m)) return [this.member(m, "~index", "indexer")];
      return [];
    });
  }

  // ---- text ----

  /** The written name in its normal form: a formatter that changes quotes or spaces must not change a name. */
  private name(node: ts.PropertyName | undefined): string {
    const name = node ? spelled(this.writtenName(node)) : "default";
    // What is cut off still tells two names apart.
    return name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH)}…${createHash("sha256").update(name).digest("hex").slice(0, 8)}` : name;
  }

  private writtenName(node: ts.PropertyName): string {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
    if (ts.isStringLiteralLike(node)) return quoted(node.text);
    if (ts.isComputedPropertyName(node)) {
      const e = node.expression;
      if (ts.isStringLiteralLike(e)) return quoted(e.text);
      return ts.isNumericLiteral(e) ? `[${e.text}]` : `[${this.written(e.getStart(this.file), e.end).replace(/\s+/g, "")}]`;
    }
    return `[${node.text}]`;
  }

  private signature(node: ts.Node, cut: ts.Node | undefined, prefix = ""): string {
    const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
    const start = decorators.length > 0 ? decorators[decorators.length - 1]!.end : node.getStart(this.file);
    if (!cut) return oneLine(prefix + this.written(start, node.end));
    const body = ts.isArrowFunction(cut) ? cut.equalsGreaterThanToken : (cut as { body?: ts.Node }).body;
    const text = prefix + this.written(start, (body ?? cut).getStart(this.file));
    // Cut before a value, what is left ends in `= ` or `= (`.
    return oneLine(body ? text : text.replace(/[=(\s]*$/, ""));
  }

  /** The text between two positions without its comments. */
  private written(start: number, end: number): string {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, this.file.languageVariant, this.file.text, undefined, start, end - start);
    let out = "";
    for (let t = scanner.scan(); t !== K.EndOfFileToken; t = scanner.scan()) {
      out += t === K.SingleLineCommentTrivia || t === K.MultiLineCommentTrivia ? " " : scanner.getTokenText();
    }
    return out;
  }

  private span(node: ts.Node): Span {
    const start = this.line(node.getStart(this.file));
    // JSX or a template that is never closed takes the blank lines at the end of the file with it.
    const end = Math.max(start, Math.min(this.lastLine, this.line(node.end - 1)));
    return { start, end, loc: this.codeLines(start, end) };
  }

  private line(position: number): number {
    return this.lines.of(position);
  }

  private codeLines(start: number, end: number): number {
    return this.lineCode[end]! - this.lineCode[start - 1]!;
  }
}

/**
 * Code with syntax errors can hold declarations whose name is missing, such as `enum { A }`. Nothing can refer to them, and
 * they have no ID: what they hold counts as code around them.
 */
function isNamed(d: Declaration): boolean {
  if (d.what === "type") {
    d.members = d.members.filter(isNamed);
    d.types = d.types.filter(isNamed);
  }
  return d.name !== "";
}

/** Gives a declaration its key, the part of its ID after the `#`, and those inside it theirs (src/compiler/keys.ts). */
function setKeys(d: Declaration, key: string): void {
  d.key = key;
  if (d.what === "member") return;
  for (const m of d.members) m.key = memberKeyIn(d.key, m.name, m.static);
  for (const t of d.types) setKeys(t, innerKey(d.key, t.name));
}

function oneLine(text: string): string {
  return shortened(clean(text).replace(/[;,]$/, ""), SIGNATURE_LENGTH);
}

function quoted(text: string): string {
  const isName = text !== "" && [...text].every((c, i) =>
    i === 0 ? ts.isIdentifierStart(c.codePointAt(0)!, ts.ScriptTarget.Latest) : ts.isIdentifierPart(c.codePointAt(0)!, ts.ScriptTarget.Latest));
  return isName ? text : `[${JSON.stringify(text)}]`;
}

function has(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some(m => m.kind === kind) ?? false);
}

function accessOf(node: ts.Node): MemberAccess {
  const { name } = node as ts.ClassElement;
  if (name && ts.isPrivateIdentifier(name) || has(node, K.PrivateKeyword)) return "private";
  return has(node, K.ProtectedKeyword) ? "protected" : "public";
}

function isJavaScript(file: ts.SourceFile): boolean {
  return isJavaScriptFile(file.fileName);
}

function isAmbient(node: ts.Node, file: ts.SourceFile): boolean {
  return file.isDeclarationFile || has(node, K.DeclareKeyword);
}

function isConstant(list: ts.VariableDeclarationList): boolean {
  const scope = list.flags & ts.NodeFlags.BlockScoped;
  return scope !== ts.NodeFlags.None && scope !== ts.NodeFlags.Let;
}

/** Statements that neither declare something of this file nor run. */
function isPassive(s: ts.Statement): boolean {
  return ts.isImportDeclaration(s) || ts.isImportEqualsDeclaration(s) || ts.isExportDeclaration(s)
    || ts.isNamespaceExportDeclaration(s) || ts.isEmptyStatement(s)
    || ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression);
}

function hasDirective(file: ts.SourceFile, text: string): boolean {
  for (const s of file.statements) {
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) return false;
    if (s.expression.text === text) return true;
  }
  return false;
}

function isExport(s: ts.Statement): boolean {
  return ts.isExportDeclaration(s) || ts.isExportAssignment(s);
}

/** `import "./polyfill"` runs code. A style sheet is none. */
function isSideEffectImport(s: ts.Statement): boolean {
  return ts.isImportDeclaration(s) && !s.importClause
    && !(ts.isStringLiteral(s.moduleSpecifier) && /\.(css|scss|sass|less|styl|pcss)$/i.test(s.moduleSpecifier.text));
}

/** The node when it has code, not only a signature. */
function bodied<T extends ts.Node & { body?: ts.Node | undefined }>(node: T): T | undefined {
  return node.body && node;
}

function* boundNames(pattern: ts.BindingPattern): Generator<ts.BindingElement & { name: ts.Identifier }> {
  for (const e of pattern.elements) {
    if (!ts.isBindingElement(e)) continue;
    if (ts.isIdentifier(e.name)) yield e as ts.BindingElement & { name: ts.Identifier };
    else yield* boundNames(e.name);
  }
}

/** `exports.a = exports.b = value` gives both names; `module.exports = value` gives `~export`. */
function commonJsExport(s: ts.Statement): { names: { name: string; node: ts.Node }[]; value: ts.Expression } | undefined {
  if (!ts.isExpressionStatement(s)) return undefined;
  const names: { name: string; node: ts.Node }[] = [];
  let value: ts.Expression = s.expression;
  while (ts.isBinaryExpression(value) && value.operatorToken.kind === K.EqualsToken) {
    const { left } = value;
    if (isModuleExports(left)) names.push({ name: "~export", node: value });
    else if (ts.isPropertyAccessExpression(left) && (isExports(left.expression) || isModuleExports(left.expression))) names.push({ name: left.name.text, node: value });
    else if (!isExports(left)) break;
    value = unwrap(value.right)!;
  }
  return names.length > 0 ? { names, value } : undefined;
}

function isExports(e: ts.Expression): boolean {
  return ts.isIdentifier(e) && e.text === "exports";
}

function isModuleExports(e: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(e) && e.name.text === "exports" && ts.isIdentifier(e.expression) && e.expression.text === "module";
}

/** Names of this file that a statement of their own exports: `export { a }`, `export default a`, `exports.a = a`. */
function exportedNames(statements: readonly ts.Statement[], javaScript: boolean): Set<string> {
  const names = new Set<string>();
  const add = (e: Value) => { if (e && ts.isIdentifier(e)) names.add(e.text); };
  for (const s of statements) {
    if (ts.isExportDeclaration(s) && !s.moduleSpecifier && s.exportClause && ts.isNamedExports(s.exportClause)) {
      for (const e of s.exportClause.elements) names.add((e.propertyName ?? e.name).text);
    } else if (ts.isExportAssignment(s)) add(unwrap(s.expression));
    else if (javaScript) {
      const value = commonJsExport(s)?.value;
      add(value);
      if (value && ts.isObjectLiteralExpression(value)) {
        for (const p of value.properties) {
          if (ts.isShorthandPropertyAssignment(p)) names.add(p.name.text);
          else if (ts.isPropertyAssignment(p)) add(unwrap(p.initializer));
        }
      }
    }
  }
  return names;
}
