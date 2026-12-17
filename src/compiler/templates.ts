import ts from "typescript";
import type { TemplateMatcher, TemplateParser, TemplateText, TemplateUses } from "./angular.ts";
import { templateFile } from "./companions.ts";
import { decode } from "./decode.ts";
import type { Disk } from "./disk.ts";
import type { AngularPlace, Markup, Place, RelationKind } from "./facts.ts";
import { keyOf, memberKey, templateKeyIn } from "./keys.ts";
import { angularClass, angularDecorator, unwrap } from "./shapes.ts";

/** How deep a list of what a component sees is followed: through constants and modules that pass on what others export. */
const MAX_DEPTH = 5;

/** What the relator of a program knows: the type checker, and where in the model a declaration is. */
export interface Resolver {
  checker: ts.TypeChecker;
  /** The places of the declarations of a symbol in the model; "outside" for a library, nothing when none is known. */
  meaning(symbol: ts.Symbol): Place[] | "outside" | undefined;
  /** The place of a declaration in the model. */
  place(declaration: ts.Node): Place | undefined;
}

/** Takes a relation from `from` and the line in the file of the template where it stands. */
export type Collect = (from: string, to: Place[], kind: RelationKind, line: number) => void;

/**
 * What the templates of a program name: components, directives and pipes of the project by their selectors and names, and
 * members by the names in expressions. Whatever is matched is matched here, never by Angular's own compiler.
 */
export class TemplateRelations {
  private readonly parser: TemplateParser;
  private readonly table: AngularPlace[];
  private readonly matcher: TemplateMatcher;
  private readonly pipes = new Map<string, number[]>();
  private readonly disk: () => Disk;
  private readonly root: string;
  /** Per program: which modules declare a class, by its place. */
  private readonly declaring = new WeakMap<ts.Program, Map<string, ts.ClassLikeDeclaration[]>>();

  /** `disk` has `root` as its boundary. */
  constructor(parser: TemplateParser, table: AngularPlace[], disk: () => Disk, root: string) {
    this.parser = parser;
    this.table = table;
    this.matcher = parser.matcher(table.map(t => (t.what === "pipe" ? undefined : t.selector)));
    table.forEach((t, index) => {
      if (t.what === "pipe" && t.pipe) this.pipes.set(t.pipe, [...(this.pipes.get(t.pipe) ?? []), index]);
    });
    this.disk = disk;
    this.root = root;
  }

  /** The templates of the components of a file; nothing when it has none that could be read. */
  relate(program: ts.Program, file: ts.SourceFile, path: string, resolver: Resolver, collect: Collect): Markup | undefined {
    if (!file.text.includes("@angular/core")) return undefined;
    let markup: Markup | undefined;
    const visit = (node: ts.Node): void => {
      if (ts.isClassLike(node)) {
        const found = this.component(program, node, path, resolver, collect);
        if (found) markup = markup ? add(markup, found) : found;
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return markup;
  }

  private component(program: ts.Program, node: ts.ClassLikeDeclaration, path: string, resolver: Resolver, collect: Collect): Markup | undefined {
    const angular = angularClass(node);
    if (angular?.what !== "component") return undefined;
    const place = resolver.place(node);
    if (!place) return undefined;
    const text = this.text(node, angular.template, angular.templateUrl, path);
    if (!text) return undefined;
    let uses: TemplateUses;
    try {
      uses = this.parser.uses(text, this.matcher);
    } catch {
      // Too deep for the parser: the reading of the file has said so.
      return undefined;
    }
    const from = memberKey(templateKeyIn(keyOf(place.key)));
    return new Component(this, program, node, from, resolver, collect).relate(uses);
  }

  private text(node: ts.ClassLikeDeclaration, template: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | false | undefined, url: string | false | undefined, path: string): TemplateText | undefined {
    const file = node.getSourceFile();
    if (template) return { text: file.text, url: path, inside: { start: template.getStart(file) + 1, end: template.end - 1 } };
    if (!url) return undefined;
    const found = templateFile(this.disk(), this.root, path, url);
    if ("reason" in found) return undefined;
    const text = decode(found.bytes);
    return text.includes("\0") ? undefined : { text, url: found.path };
  }

  // ---- for the component ----

  entry(index: number): AngularPlace {
    return this.table[index]!;
  }

  pipesNamed(name: string): number[] {
    return this.pipes.get(name) ?? [];
  }

  /** The modules of the program whose `declarations` name a class, by the place of the class. */
  modulesDeclaring(program: ts.Program, resolver: Resolver, place: Place): ts.ClassLikeDeclaration[] {
    let index = this.declaring.get(program);
    if (!index) {
      index = new Map();
      this.declaring.set(program, index);
      for (const file of program.getSourceFiles()) {
        if (file.isDeclarationFile || !file.text.includes("NgModule")) continue;
        const visit = (node: ts.Node): void => {
          if (ts.isClassLike(node)) {
            const module = angularDecorator(node, ["NgModule"]);
            for (const declared of classesIn(listOf(module?.options, "declarations"), resolver, 0, false)) {
              const key = `${declared.path}\0${declared.key}`;
              index!.set(key, [...(index!.get(key) ?? []), node]);
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(file);
      }
    }
    return index.get(`${place.path}\0${place.key}`) ?? [];
  }
}

/** The template of one component. */
class Component {
  private readonly markup: Markup = {
    components: { project: 0, ambiguous: 0, other: 0 }, directives: { project: 0, ambiguous: 0 }, pipes: { project: 0, other: 0 }, names: { project: 0, local: 0, other: 0 },
  };
  private visible: Set<string> | undefined;
  private readonly all: TemplateRelations;
  private readonly program: ts.Program;
  private readonly node: ts.ClassLikeDeclaration;
  /** `~template` of the class, as a place in its file. */
  private readonly from: string;
  private readonly resolver: Resolver;
  private readonly collect: Collect;

  constructor(all: TemplateRelations, program: ts.Program, node: ts.ClassLikeDeclaration, from: string, resolver: Resolver, collect: Collect) {
    this.all = all;
    this.program = program;
    this.node = node;
    this.from = from;
    this.resolver = resolver;
    this.collect = collect;
  }

  relate(uses: TemplateUses): Markup {
    for (const element of uses.elements) this.element(element);
    for (const pipe of uses.pipes) {
      const found = this.one(this.all.pipesNamed(pipe.name));
      if (found === undefined) this.markup.pipes.other++;
      else {
        this.markup.pipes.project++;
        this.collect(this.from, [this.all.entry(found).place], "call", pipe.line);
      }
    }
    for (const name of uses.names) this.name(name);
    return this.markup;
  }

  private element({ line, isKnown, matches, inputs, outputs }: TemplateUses["elements"][number]): void {
    const components = matches.filter(i => this.all.entry(i).what === "component");
    const targets: number[] = [];
    if (components.length > 0) {
      const found = this.one(components);
      if (found === undefined) this.markup.components.ambiguous++;
      else {
        this.markup.components.project++;
        targets.push(found);
      }
    } else if (!isKnown) this.markup.components.other++;
    // Directives of one selector are one directive, told apart like components; others can apply together.
    const directives = Map.groupBy(matches.filter(i => this.all.entry(i).what === "directive"), i => this.all.entry(i).selector);
    for (const group of directives.values()) {
      const found = this.one(group);
      if (found === undefined) this.markup.directives.ambiguous++;
      else {
        this.markup.directives.project++;
        targets.push(found);
      }
    }
    for (const index of targets) {
      const { place, aliases = {} } = this.all.entry(index);
      this.collect(this.from, [place], "call", line);
      const declaration = this.declarationOf(place);
      for (const binding of [...inputs, ...outputs]) {
        const member = aliases[binding.name] ?? binding.name;
        const to = this.member(place, declaration, member);
        if (to.length > 0) this.collect(this.from, to, "use", binding.line);
      }
    }
  }

  /** One of several classes that fit, by what the component sees; nothing when that does not decide. */
  private one(candidates: number[]): number | undefined {
    if (candidates.length <= 1) return candidates[0];
    this.visible ??= this.sees();
    const seen = candidates.filter(i => this.visible!.has(id(this.all.entry(i).place)));
    return seen.length === 1 ? seen[0] : undefined;
  }

  /** The classes the component sees: those its `imports` name, or those of the modules that declare it. */
  private sees(): Set<string> {
    const seen = new Set<string>();
    const own = angularDecorator(this.node, ["Component"]);
    for (const p of classesIn(listOf(own?.options, "imports"), this.resolver, 0, true)) seen.add(id(p));
    const place = this.resolver.place(this.node);
    for (const module of place ? this.all.modulesDeclaring(this.program, this.resolver, place) : []) {
      const options = angularDecorator(module, ["NgModule"])?.options;
      for (const p of classesIn(listOf(options, "declarations"), this.resolver, 0, false)) seen.add(id(p));
      for (const p of classesIn(listOf(options, "imports"), this.resolver, 0, true)) seen.add(id(p));
    }
    return seen;
  }

  /** The class of the project at a place, when this program holds it. */
  private declarationOf(place: Place): ts.ClassLikeDeclaration | undefined {
    for (const file of this.program.getSourceFiles()) {
      if (file.isDeclarationFile) continue;
      const found = file.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === keyOf(place.key));
      if (found && same(this.resolver.place(found), place)) return found;
    }
    return undefined;
  }

  /** A member of a class that a binding sets, also an inherited one. */
  private member(place: Place, declaration: ts.ClassLikeDeclaration | undefined, name: string): Place[] {
    const { checker } = this.resolver;
    if (!declaration?.name) return [{ path: place.path, key: memberKey(`${keyOf(place.key)}.${name}`) }];
    const type = checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(declaration.name)!);
    const symbol = checker.getPropertyOfType(type, name);
    const meaning = symbol && this.resolver.meaning(symbol);
    return Array.isArray(meaning) ? meaning : [];
  }

  /** A name and the names after it, followed through the types the checker knows. */
  private name({ local, steps }: TemplateUses["names"][number]): void {
    if (local) {
      this.markup.names.local++;
      return;
    }
    const { checker } = this.resolver;
    const symbol = this.node.name && checker.getSymbolAtLocation(this.node.name);
    let type: ts.Type | undefined = symbol && checker.getDeclaredTypeOfSymbol(symbol);
    // A step that leads where the one before led says nothing new: `customer.name` of a type written inside `customer`.
    let before = "";
    for (const [index, step] of steps.entries()) {
      const property = type && checker.getPropertyOfType(checker.getApparentType(type), step.name);
      if (index === 0) this.markup.names[property ? "project" : "other"]++;
      if (!property) return;
      const meaning = this.resolver.meaning(property);
      const here = Array.isArray(meaning) ? meaning.map(id).join("\n") : "";
      if (Array.isArray(meaning) && (here !== before || step.called)) this.collect(this.from, meaning, step.called ? "call" : "use", step.line);
      before = here;
      let next: ts.Type | undefined = checker.getTypeOfSymbol(property);
      if (step.called) next = next.getCallSignatures()[0]?.getReturnType();
      type = next && checker.getNonNullableType(next);
    }
  }
}

/** The elements of a list in the object of a decorator. */
export function listOf(options: ts.ObjectLiteralExpression | undefined, name: string): ts.Expression[] {
  const property = options?.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === name);
  const value = unwrap(property?.initializer);
  return value ? [value] : [];
}

/**
 * The classes of the project these expressions name: through arrays, spreads and constants, and through modules to what
 * they export, when `throughModules`.
 */
export function classesIn(expressions: ts.Expression[], resolver: Resolver, depth: number, throughModules: boolean): Place[] {
  if (depth > MAX_DEPTH) return [];
  const found: Place[] = [];
  for (const e of expressions) {
    const value = unwrap(e);
    if (!value) continue;
    if (ts.isArrayLiteralExpression(value)) found.push(...classesIn(value.elements.map(x => (ts.isSpreadElement(x) ? x.expression : x)), resolver, depth, throughModules));
    else if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value)) {
      let symbol = resolver.checker.getSymbolAtLocation(value);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = resolver.checker.getAliasedSymbol(symbol);
      for (const d of symbol?.declarations ?? []) {
        if (ts.isClassLike(d)) {
          const place = resolver.place(d);
          if (place) found.push(place);
          const module = throughModules ? angularDecorator(d, ["NgModule"]) : undefined;
          if (module) found.push(...classesIn(listOf(module.options, "exports"), resolver, depth + 1, true));
        } else if (ts.isVariableDeclaration(d) && d.initializer) found.push(...classesIn([d.initializer], resolver, depth + 1, throughModules));
      }
    }
  }
  return found;
}

/** A place as one text; a type and a member of the same key are told apart. */
function id(place: Place): string {
  return `${place.path}\0${place.key}`;
}

function same(a: Place | undefined, b: Place): boolean {
  return a !== undefined && a.path === b.path && a.key === b.key;
}

function add(to: Markup, more: Markup): Markup {
  for (const group of Object.keys(to) as (keyof Markup)[]) {
    const target = to[group] as Record<string, number>, source = more[group] as Record<string, number>;
    for (const k of Object.keys(target)) target[k]! += source[k]!;
  }
  return to;
}
