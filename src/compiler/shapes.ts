import ts from "typescript";

/**
 * What a value is by the form of its code: a function, a component or function that a call makes or wraps, a hook, an
 * object that holds code. Without installed packages nothing has a type, so the form decides.
 */

export type Value = ts.Expression | undefined;

/**
 * Calls that give back a function or component. Without installed packages their result has no type, so the form of the
 * code decides: the same declaration must not change its kind when packages are installed.
 */
const MAKERS = new Set(["memo", "forwardRef", "observer", "lazy", "dynamic", "defineAsyncComponent", "cva", "withProps", "withRef"]);

/** Those that do so only when they are given one: `withAuth(Page)`, but not `withDefaults(options)`. */
const WRAPPERS = /^(with[A-Z].*|cache|connect|memoize|(debounce|throttle).*)$/;

/** The expression without brackets and type claims around it. */
export function unwrap(e: Value): Value {
  while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e))) e = e.expression;
  return e;
}

export function isFunction(e: ts.Node | undefined): e is ts.ArrowFunction | ts.FunctionExpression {
  return e !== undefined && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));
}

/** `const` alone: `using` and `await using` are constant too, but hold something to dispose of, not code to call. */
export function isPlainConst(list: ts.VariableDeclarationList): boolean {
  return (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
}

/** `Object.freeze(x)`. */
function isFreeze(e: ts.Node): e is ts.CallExpression {
  return ts.isCallExpression(e) && e.arguments.length === 1 && ts.isPropertyAccessExpression(e.expression)
    && ts.isIdentifier(e.expression.expression) && e.expression.expression.text === "Object" && e.expression.name.text === "freeze";
}

/** Whether an entry of an object is code written in place: a method, an accessor, a function that is no loader. */
function isCode(p: ts.ObjectLiteralElementLike): boolean {
  return ts.isMethodDeclaration(p) || ts.isAccessor(p) || ts.isPropertyAssignment(p) && isEntryFunction(unwrap(p.initializer));
}

/** A function written as the value of an entry, other than a loader: `save: async () => {}`, but not `page: () => import("./page")`. */
export function isEntryFunction(e: Value): boolean {
  return isFunction(e) && !isLoader(e);
}

/**
 * `() => import("./page")`, also with `.then(m => m.Page)` after it: it names a module to load, as an import does, and does
 * nothing else. A loader takes nothing and has no body of statements.
 */
function isLoader(e: ts.ArrowFunction | ts.FunctionExpression): boolean {
  if (!ts.isArrowFunction(e) || e.parameters.length > 0 || ts.isBlock(e.body)) return false;
  let call = unwrap(e.body);
  while (call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "then") call = unwrap(call.expression.expression);
  return call !== undefined && ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword;
}

/** The object of a value such as `{ load() {} } as const` or `Object.freeze({ … })`. */
export function objectOf(value: Value): ts.ObjectLiteralExpression | undefined {
  let e = unwrap(value);
  while (e && isFreeze(e)) e = unwrap(e.arguments[0]);
  return e && ts.isObjectLiteralExpression(e) ? e : undefined;
}

/** The object of a value, when it holds code. */
export function holdingObject(value: Value): ts.ObjectLiteralExpression | undefined {
  const object = objectOf(value);
  return object?.properties.some(isCode) ? object : undefined;
}

/**
 * Whether an object literal is the value of a constant at the top of a module or of `export default`, with code or without.
 * What it names, `{ load }`, is then known for good: nothing can put another `load` in its place.
 */
export function isTopObject(object: ts.ObjectLiteralExpression): boolean {
  let n: ts.Node = object;
  while (n.parent && (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent) || ts.isSatisfiesExpression(n.parent)
    || ts.isNonNullExpression(n.parent) || ts.isTypeAssertionExpression(n.parent) || isFreeze(n.parent) && n.parent.arguments[0] === n)) n = n.parent;
  const p = n.parent;
  if (objectOf(n as ts.Expression) !== object) return false;
  if (ts.isVariableDeclaration(p) && p.initializer === n && ts.isIdentifier(p.name)) {
    const list = p.parent;
    return ts.isVariableDeclarationList(list) && isPlainConst(list) && ts.isVariableStatement(list.parent) && ts.isSourceFile(list.parent.parent);
  }
  return p !== undefined && ts.isExportAssignment(p) && !p.isExportEquals && ts.isSourceFile(p.parent);
}

export function isWrapped(value: Value): boolean {
  if (!value) return false;
  if (ts.isTaggedTemplateExpression(value)) return firstName(value.tag) === "styled";
  if (!ts.isCallExpression(value)) return false;
  let callee = unwrap(value.expression)!;
  const first = unwrap(value.arguments[0]);
  // Object.assign(Menu, { Item }) is still the component it starts with.
  if (ts.isPropertyAccessExpression(callee) && firstName(callee) === "Object" && callee.name.text === "assign") return isFunction(first) || isWrapped(first);
  // connect(state)(Cart)
  while (ts.isCallExpression(callee)) callee = unwrap(callee.expression)!;
  const last = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
  return MAKERS.has(last) && first !== undefined || WRAPPERS.test(last) && takesFunction(value, true) || firstName(callee) === "styled";
}

/** `const useCart = create(set => …)`: React asks for such names, and nothing but a hook should have one. */
export function isHook(name: string, value: Value): boolean {
  return /^use[A-Z]/.test(name) && value !== undefined && ts.isCallExpression(value) && takesFunction(value, false);
}

/** Whether a call is given a function, also inside another call; or a component, by the form of its name. */
function takesFunction(call: ts.CallExpression, orComponent: boolean): boolean {
  return call.arguments.some(a => {
    const e = unwrap(a)!;
    return isFunction(e) || ts.isCallExpression(e) && takesFunction(e, orComponent) || orComponent && ts.isIdentifier(e) && /^[A-Z].*[a-z]/.test(e.text);
  });
}

/** `styled` of `styled.div`, `styled(Button)` and `styled.div.attrs({})`. */
function firstName(e: ts.Expression): string {
  while (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e)) e = e.expression;
  return ts.isIdentifier(e) ? e.text : "";
}

// ---- Vue ----

/** Calls that make a component of the options they are given. */
const COMPONENT_MAKERS = new Set(["defineComponent", "defineNuxtComponent", "extend"]);

/**
 * The options of a component in a .vue file: `export default { … }`, `export default defineComponent({ … })` and
 * `Vue.extend({ … })`. In a .vue file the component is the module: there is one module per file, however the component is
 * written, and whoever names it in a template uses the module. Its members are the entries with code at the top of the
 * options (`data`, `setup`, `mounted`) and in `methods` and `computed` (`componentMembers`); anything else in the object
 * belongs to the module itself. In a .ts or .js file the same object stays the type `default` (holdingObject).
 */
export function componentOptions(statement: ts.ExportAssignment): ts.ObjectLiteralExpression | undefined {
  if (statement.isExportEquals) return undefined;
  const value = unwrap(statement.expression);
  if (value && ts.isCallExpression(value) && value.arguments.length === 1) {
    const callee = unwrap(value.expression)!;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
    return COMPONENT_MAKERS.has(name) ? objectOf(value.arguments[0]) : undefined;
  }
  return objectOf(value);
}

/** Where an entry of the options of a component stands: at the top, in `methods` or in `computed`. */
export type ComponentPlace = "option" | "method" | "computed";

/** The entries of the options of a component that are members of its module, with the node each one is. */
export function* componentMembers(options: ts.ObjectLiteralExpression): Generator<{ entry: ts.ObjectLiteralElementLike; place: ComponentPlace }> {
  for (const entry of options.properties) {
    const name = entry.name && (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) ? entry.name.text : undefined;
    const inner = (name === "methods" || name === "computed") && ts.isPropertyAssignment(entry) ? objectOf(entry.initializer) : undefined;
    if (inner) {
      for (const e of inner.properties) if (isCode(e) || name === "computed" && isComputedObject(e)) yield { entry: e, place: name === "methods" ? "method" : "computed" };
    } else if (isCode(entry)) yield { entry, place: "option" };
  }
}

/** `full: { get() {}, set(v) {} }` in `computed`. */
function isComputedObject(e: ts.ObjectLiteralElementLike): boolean {
  return ts.isPropertyAssignment(e) && objectOf(e.initializer)?.properties.some(isCode) === true;
}

// ---- Angular ----

/** What a decorator of Angular says about a class, read from the written text alone. */
export interface AngularClass {
  what: "component" | "directive" | "pipe";
  /** The object given to the decorator. */
  options: ts.ObjectLiteralExpression | undefined;
  /** As written; empty when the value is no written text. */
  selector?: string;
  /** The name of a pipe; empty when it is no written text. */
  pipe?: string;
  /** `template: "…"` as written, or `false` when the value is no written text. */
  template?: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | false;
  /** `templateUrl: "…"`, or `false` when the value is no written text. */
  templateUrl?: string | false;
  /** Inputs and outputs whose name in a template is not the name of the member: alias to member. */
  aliases: Record<string, string>;
}

const DECORATORS: Record<string, AngularClass["what"]> = { Component: "component", Directive: "directive", Pipe: "pipe" };

/** The names a file gives to what it imports from a package: local name to the name exported there; `*` for a namespace. */
const importsByFile = new WeakMap<ts.SourceFile, Map<string, Map<string, string>>>();

function importsOf(file: ts.SourceFile): Map<string, Map<string, string>> {
  let found = importsByFile.get(file);
  if (found) return found;
  found = new Map();
  for (const s of file.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || !s.importClause || s.importClause.isTypeOnly) continue;
    const names = found.get(s.moduleSpecifier.text) ?? new Map<string, string>();
    const { namedBindings } = s.importClause;
    if (namedBindings && ts.isNamespaceImport(namedBindings)) names.set(namedBindings.name.text, "*");
    else if (namedBindings) for (const e of namedBindings.elements) if (!e.isTypeOnly) names.set(e.name.text, (e.propertyName ?? e.name).text);
    found.set(s.moduleSpecifier.text, names);
  }
  importsByFile.set(file, found);
  return found;
}

/**
 * The name that `from` exports and this expression stands for, by what the file imports: `Component` for `Component`,
 * `C` with `import { Component as C }` and `ng.Component` with `import * as ng`. A function of the file's own is none.
 */
export function importedName(e: ts.Expression, from: string): string | undefined {
  const names = importsOf(e.getSourceFile()).get(from);
  if (!names) return undefined;
  if (ts.isIdentifier(e)) {
    const name = names.get(e.text);
    return name === "*" ? undefined : name;
  }
  return ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && names.get(e.expression.text) === "*" ? e.name.text : undefined;
}

/** Whether the file imports from a package at all. */
export function importsFrom(file: ts.SourceFile, from: string): boolean {
  return importsOf(file).has(from);
}

/** The call of a decorator of `@angular/core`, by its name there, and the object given to it. */
export function angularDecorator(node: ts.Node, names: readonly string[]): { name: string; options: ts.ObjectLiteralExpression | undefined } | undefined {
  if (!ts.canHaveDecorators(node)) return undefined;
  for (const d of ts.getDecorators(node) ?? []) {
    const call = d.expression;
    if (!ts.isCallExpression(call)) continue;
    const name = importedName(call.expression, "@angular/core");
    if (name && names.includes(name)) return { name, options: objectOf(call.arguments[0]) };
  }
  return undefined;
}

/** A component, directive or pipe of Angular: what its decorator says, as far as it is written text. */
export function angularClass(node: ts.ClassLikeDeclaration): AngularClass | undefined {
  if (!importsFrom(node.getSourceFile(), "@angular/core")) return undefined;
  const found = angularDecorator(node, Object.keys(DECORATORS));
  if (!found) return undefined;
  const { options } = found;
  const what = DECORATORS[found.name]!;
  const fact: AngularClass = { what, options, aliases: {} };
  const value = (name: string) => options?.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyName(p.name) === name)?.initializer;
  const text = (name: string) => {
    const v = unwrap(value(name));
    return v === undefined ? undefined : ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v) ? v.text : "";
  };
  if (what !== "pipe") {
    const selector = text("selector");
    if (selector !== undefined) fact.selector = selector;
  } else {
    const pipe = text("name");
    if (pipe !== undefined) fact.pipe = pipe;
  }
  if (what === "component") {
    const template = unwrap(value("template"));
    if (template) fact.template = ts.isStringLiteral(template) || ts.isNoSubstitutionTemplateLiteral(template) ? template : false;
    const url = text("templateUrl");
    if (url !== undefined) fact.templateUrl = url === "" ? false : url;
  }
  if (what !== "pipe") {
    for (const list of ["inputs", "outputs"]) {
      const v = unwrap(value(list));
      if (v && ts.isArrayLiteralExpression(v)) for (const e of v.elements) aliasOfEntry(unwrap(e), fact.aliases);
    }
    for (const m of node.members) aliasOfMember(m, fact.aliases);
  }
  return fact;
}

/** `"member: alias"` or `{ name: "member", alias: "alias" }` in `inputs` or `outputs`. */
function aliasOfEntry(e: Value, aliases: Record<string, string>): void {
  if (e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))) {
    const [member, alias] = e.text.split(":").map(s => s.trim());
    if (member && alias && alias !== member) aliases[alias] = member;
  } else if (e && ts.isObjectLiteralExpression(e)) {
    const member = textOf(e, "name"), alias = textOf(e, "alias");
    if (member && alias && alias !== member) aliases[alias] = member;
  }
}

/** `@Input("alias")`, `@Input({ alias })`, `@Output("alias")`, `input({ alias })`, `output({ alias })`, `model(v, { alias })` and kin. */
function aliasOfMember(m: ts.ClassElement, aliases: Record<string, string>): void {
  if (!m.name || !(ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) return;
  const member = m.name.text;
  let alias: string | undefined;
  const decorator = angularDecoratorCall(m, ["Input", "Output"]);
  if (decorator) {
    const first = unwrap(decorator.arguments[0]);
    alias = first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) ? first.text : first && ts.isObjectLiteralExpression(first) ? textOf(first, "alias") : undefined;
  } else if (ts.isPropertyDeclaration(m)) {
    const call = unwrap(m.initializer);
    if (call && ts.isCallExpression(call)) {
      // input.required(…) and model.required(…)
      const callee = ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "required" ? call.expression.expression : call.expression;
      const name = importedName(callee, "@angular/core");
      if (name === "input" || name === "output" || name === "model") {
        const options = call.arguments.map(a => unwrap(a)).find((a): a is ts.ObjectLiteralExpression => a !== undefined && ts.isObjectLiteralExpression(a) && textOf(a, "alias") !== undefined);
        alias = options && textOf(options, "alias");
      }
    }
  }
  if (alias && alias !== member) aliases[alias] = member;
}

function angularDecoratorCall(node: ts.Node, names: string[]): ts.CallExpression | undefined {
  if (!ts.canHaveDecorators(node)) return undefined;
  for (const d of ts.getDecorators(node) ?? []) {
    if (ts.isCallExpression(d.expression) && names.includes(importedName(d.expression.expression, "@angular/core") ?? "")) return d.expression;
  }
  return undefined;
}

/** A property of an object whose value is written text. */
function textOf(object: ts.ObjectLiteralExpression, name: string): string | undefined {
  for (const p of object.properties) {
    if (!ts.isPropertyAssignment(p) || propertyName(p.name) !== name) continue;
    const v = unwrap(p.initializer);
    return v && (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) ? v.text : undefined;
  }
  return undefined;
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name) ? name.text : undefined;
}
