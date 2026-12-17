import ts from "typescript";
import type { Place } from "./facts.ts";
import { angularDecorator, importedName, unwrap } from "./shapes.ts";
import { classesIn, listOf, type Resolver } from "./templates.ts";

/** What a file of Angular says about the part a class plays, read from the code: a route names a page, a start a view. */
export interface RoleFact {
  to: Place;
  role: "Page" | "View";
}

/**
 * The classes this file names as the target of a route or as what an app starts with:
 * - `{ path: "…", component: X }` and `{ path: "…", loadComponent: () => import("…").then(m => m.X) }` in a file that
 *   imports from `@angular/router`: X is a page. `loadChildren` loads routes, not a page, and gives none.
 * - `bootstrapApplication(X)` of `@angular/platform-browser`, and `bootstrap: [X]` of an `@NgModule`: X is a view.
 */
export function rolesIn(file: ts.SourceFile, resolver: Resolver): RoleFact[] {
  const found = new Map<string, RoleFact>();
  const add = (places: Place[], role: RoleFact["role"]) => {
    for (const to of places) if (!found.has(`${to.path}\0${to.key}`)) found.set(`${to.path}\0${to.key}`, { to, role });
  };
  const routes = importsRouter(file);
  const visit = (node: ts.Node): void => {
    if (routes && ts.isObjectLiteralExpression(node) && isRoute(node)) {
      const component = valueOf(node, "component"), lazy = valueOf(node, "loadComponent");
      if (component) add(classesIn([component], resolver, 0, false), "Page");
      else if (lazy) add(loaded(lazy, resolver), "Page");
    } else if (ts.isCallExpression(node) && node.arguments[0] && importedName(node.expression, "@angular/platform-browser") === "bootstrapApplication") {
      add(classesIn([node.arguments[0]], resolver, 0, false), "View");
    } else if (ts.isClassLike(node)) {
      const module = angularDecorator(node, ["NgModule"]);
      if (module) add(classesIn(listOf(module.options, "bootstrap"), resolver, 0, false), "View");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...found.values()];
}

/** Whether the file imports from the router, a type alone included: `import type { Routes }` is how routes are written. */
function importsRouter(file: ts.SourceFile): boolean {
  return file.statements.some(s => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === "@angular/router");
}

/** An object with `path` as written text: what the router reads. */
function isRoute(object: ts.ObjectLiteralExpression): boolean {
  const path = unwrap(valueOf(object, "path"));
  return path !== undefined && (ts.isStringLiteral(path) || ts.isNoSubstitutionTemplateLiteral(path));
}

function valueOf(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const p of object.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
  }
  return undefined;
}

/**
 * The class a function that loads a component gives: `() => import("…").then(m => m.X)`, `m.default`, an import alone
 * (its default export), and `async () => (await import("…")).X`.
 */
function loaded(value: ts.Expression, resolver: Resolver): Place[] {
  const body = returned(unwrap(value));
  if (!body) return [];
  if (isImport(body)) return defaultOf(body, resolver);
  if (ts.isCallExpression(body) && ts.isPropertyAccessExpression(body.expression) && body.expression.name.text === "then") {
    const picked = returned(unwrap(body.arguments[0]));
    return picked ? classesIn([picked], resolver, 0, false) : [];
  }
  return ts.isPropertyAccessExpression(body) ? classesIn([body], resolver, 0, false) : [];
}

/** What a function returns, when it is one expression: the body of an arrow, or a block of one `return`. */
function returned(value: ts.Expression | undefined): ts.Expression | undefined {
  if (!value || !(ts.isArrowFunction(value) || ts.isFunctionExpression(value))) return undefined;
  const { body } = value;
  if (!ts.isBlock(body)) return unwrap(body);
  const only = body.statements.length === 1 ? body.statements[0] : undefined;
  return only && ts.isReturnStatement(only) ? unwrap(only.expression) : undefined;
}

function isImport(e: ts.Expression): e is ts.CallExpression {
  return ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.ImportKeyword;
}

/** The class a module exports as its default, found through the module the import names. */
function defaultOf(call: ts.CallExpression, resolver: Resolver): Place[] {
  const { checker } = resolver;
  const specifier = call.arguments[0];
  const module = specifier && checker.getSymbolAtLocation(specifier);
  let symbol = module && checker.tryGetMemberInModuleExports("default", module);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return (symbol?.declarations ?? []).filter(ts.isClassLike).flatMap(d => {
    const place = resolver.place(d);
    return place ? [place] : [];
  });
}
