/**
 * The parser of Angular templates. This is the only file that imports `@angular/compiler`, and it does so at the first need:
 * a project without Angular never loads it. Only the parser is used; what a template names is matched by EcmaScope itself,
 * so that the result is the same with and without the project's installed packages. No object of Angular leaves this file.
 */
import type {
  AST, Binary, BindingPipe, Call, Conditional, PropertyRead, SafeCall, SafePropertyRead, SelectorMatcher, TmplAstBoundAttribute,
  TmplAstBoundEvent, TmplAstDeferredBlock, TmplAstElement, TmplAstForLoopBlock, TmplAstIfBlockBranch, TmplAstLetDeclaration,
  TmplAstNode, TmplAstReference, TmplAstSwitchBlockCase, TmplAstTemplate, TmplAstTextAttribute,
} from "@angular/compiler";
import { Lines } from "./measure.ts";

type Ng = typeof import("@angular/compiler");

let loading: Promise<Ng> | undefined;

/** Loads the parser once. */
export function loadAngular(): Promise<Ng> {
  return (loading ??= import("@angular/compiler"));
}

/** Whether this process has loaded the parser. */
export function isAngularLoaded(): boolean {
  return loading !== undefined;
}

/** What a template is, as far as reading it can tell. */
export interface TemplateFacts {
  /** Problems the parser reports; the template counts like a source file with syntax errors. */
  errors: number;
  /** 1, and one for each way the template can take: `@if`, `@for`, `*ngIf`, `?:`, `&&`, and the others in docs/mapping.md. */
  complexity: number;
}

/** A template to read: the text of a whole file, and where in it the template stands. */
export interface TemplateText {
  text: string;
  /** For the messages of the parser only. */
  url: string;
  /** The template is a string in a source file: from the first character after its quote to the quote that ends it. */
  inside?: { start: number; end: number };
}

/** A binding of an element: an attribute, an input or an output, by the name the template gives it. */
export interface BindingUse {
  name: string;
  line: number;
}

/** An element of a template, or a template made from a `*` attribute, and what its selector matches. */
export interface ElementUse {
  line: number;
  /** An element of HTML or SVG, or one of Angular's own such as `ng-container`; false for a name that stands for a component. */
  isKnown: boolean;
  /** The selectors that match it, by their place in the list the matcher was made from. */
  matches: number[];
  /** Attributes and inputs, which can both set an input. */
  inputs: BindingUse[];
  outputs: BindingUse[];
}

/** A name in an expression and the names that follow it: `order.customer.name`, `save()`. */
export interface NameUse {
  line: number;
  /** A name the template declares itself: `let x`, `#ref`, `@let`, the variables of `@for`, `as` names, `$event`. */
  local: boolean;
  steps: { name: string; called: boolean; line: number }[];
}

/** What a template names. */
export interface TemplateUses {
  elements: ElementUse[];
  pipes: BindingUse[];
  names: NameUse[];
}

/** The selectors of the components and directives of a project, made ready to match elements against. */
export interface TemplateMatcher {
  readonly matcher: SelectorMatcher<number>;
}

/** Reads templates. Made once the parser is loaded. */
export class TemplateParser {
  private readonly ng: Ng;
  private readonly Measure: ReturnType<typeof measureClass>;
  private readonly Uses: ReturnType<typeof usesClass>;
  private readonly elements: InstanceType<Ng["DomElementSchemaRegistry"]>;

  constructor(ng: Ng) {
    this.ng = ng;
    this.Measure = measureClass(ng);
    this.Uses = usesClass(ng);
    this.elements = new ng.DomElementSchemaRegistry();
  }

  facts(template: TemplateText): TemplateFacts {
    const parsed = this.parse(template);
    const measure = new this.Measure();
    for (const node of parsed.nodes) measure.visit(node);
    return { errors: parsed.errors?.length ?? 0, complexity: 1 + measure.branches };
  }

  /** A selector that is no valid one matches nothing. */
  matcher(selectors: (string | undefined)[]): TemplateMatcher {
    const matcher = new this.ng.SelectorMatcher<number>();
    selectors.forEach((selector, index) => {
      if (!selector) return;
      try {
        matcher.addSelectables(this.ng.CssSelector.parse(selector), index);
      } catch {
        // Angular would refuse it too.
      }
    });
    return { matcher };
  }

  /** What the template names, each with the line it stands on in `text`. */
  uses(template: TemplateText, matcher: TemplateMatcher): TemplateUses {
    const { nodes } = this.parse(template);
    const declared = new Declared(this.ng);
    for (const node of nodes) declared.visit(node);
    const uses = new this.Uses(new Lines(template.text), matcher.matcher, this.elements, declared.names);
    for (const node of nodes) uses.visit(node);
    return { elements: uses.elements, pipes: uses.pipes, names: uses.names };
  }

  /**
   * Options are fixed here: nothing comes from the settings of the project. Block and `@let` syntax are on. A string in a source
   * file is read in place, with its escapes, so that every position the parser gives counts in the lines of that file.
   */
  private parse({ text, url, inside }: TemplateText) {
    const options = { preserveWhitespaces: false, enableBlockSyntax: true, enableLetSyntax: true };
    if (!inside) return this.ng.parseTemplate(text, url, options);
    const lines = new Lines(text);
    const line = lines.of(inside.start);
    const range = { startPos: inside.start, endPos: inside.end, startLine: line - 1, startCol: inside.start - lines.starts[line - 1]! };
    return this.ng.parseTemplate(text, url, { ...options, range, escapedString: true });
  }
}

/** Loads the parser if need be. */
export async function templateParser(): Promise<TemplateParser> {
  return new TemplateParser(await loadAngular());
}

/** The structural directives of Angular's common module that decide whether or how often a part is shown. */
const BRANCHING_ATTRIBUTES = new Set(["ngIf", "ngForOf", "ngSwitchCase"]);

const BRANCHING_OPERATORS = new Set(["&&", "||", "??"]);

/** A walk through a template that counts the ways it can take. */
function measureClass(ng: Ng) {
  return class Measure extends walkClass(ng) {
    branches = 0;

    override visitIfBlockBranch(block: TmplAstIfBlockBranch): void {
      if (block.expression) this.branches++;
      super.visitIfBlockBranch(block);
    }

    override visitForLoopBlock(block: TmplAstForLoopBlock): void {
      this.branches++;
      super.visitForLoopBlock(block);
    }

    override visitSwitchBlockCase(block: TmplAstSwitchBlockCase): void {
      if (block.expression) this.branches++;
      super.visitSwitchBlockCase(block);
    }

    override visitDeferredBlock(deferred: TmplAstDeferredBlock): void {
      this.branches++;
      super.visitDeferredBlock(deferred);
    }

    override visitTemplate(template: TmplAstTemplate): void {
      const names = new Set(this.attributesOf(template).map(a => a.name));
      for (const name of names) if (BRANCHING_ATTRIBUTES.has(name)) this.branches++;
      super.visitTemplate(template);
    }

    override visitConditional(ast: Conditional, context: unknown): void {
      this.branches++;
      super.visitConditional(ast, context);
    }

    override visitBinary(ast: Binary, context: unknown): void {
      if (BRANCHING_OPERATORS.has(ast.operation)) this.branches++;
      super.visitBinary(ast, context);
    }
  };
}

/**
 * Angular's walk through a template and its expressions, with two changes. A template made from `*ngIf` on an element
 * repeats the bindings of that element; only those of the `*` attribute are its own. And no binding is visited twice.
 */
function walkClass(ng: Ng) {
  return class Walk extends ng.CombinedRecursiveAstVisitor {
    private readonly seen = new WeakSet<object>();

    /** The attributes a template node carries itself: those of `*ngIf="…"`, or all of a written `<ng-template>`. */
    protected attributesOf(template: TmplAstTemplate): { name: string }[] {
      return isWritten(ng, template) ? [...template.templateAttrs, ...template.attributes, ...template.inputs] : template.templateAttrs;
    }

    override visitTemplate(template: TmplAstTemplate): void {
      if (isWritten(ng, template)) {
        super.visitTemplate(template);
        return;
      }
      this.visitAllTemplateNodes(template.templateAttrs);
      this.visitAllTemplateNodes(template.variables);
      this.visitAllTemplateNodes(template.children);
    }

    override visitBoundAttribute(attribute: TmplAstBoundAttribute): void {
      if (this.once(attribute)) super.visitBoundAttribute(attribute);
    }

    override visitBoundEvent(event: TmplAstBoundEvent): void {
      if (this.once(event)) super.visitBoundEvent(event);
    }

    private once(node: object): boolean {
      if (this.seen.has(node)) return false;
      this.seen.add(node);
      return true;
    }
  };
}

/** Names that the template declares for all of it: `#ref` and `@let`. Angular lets them be seen in the views below too. */
class Declared {
  readonly names = new Set<string>(["$event", "$any"]);
  private readonly walk: { visit(node: TmplAstNode): void };

  constructor(ng: Ng) {
    const names = this.names;
    this.walk = new (class extends ng.CombinedRecursiveAstVisitor {
      override visitReference(reference: TmplAstReference): void {
        names.add(reference.name);
      }

      override visitLetDeclaration(declaration: TmplAstLetDeclaration): void {
        names.add(declaration.name);
        super.visitLetDeclaration(declaration);
      }
    })();
  }

  visit(node: TmplAstNode): void {
    this.walk.visit(node);
  }
}

/** A walk that notes what a template names: elements and what matches them, pipes, and the names in its expressions. */
function usesClass(ng: Ng) {
  return class Uses extends walkClass(ng) {
    readonly elements: ElementUse[] = [];
    readonly pipes: BindingUse[] = [];
    readonly names: NameUse[] = [];
    private readonly lines: Lines;
    private readonly matcher: SelectorMatcher<number>;
    private readonly known: InstanceType<Ng["DomElementSchemaRegistry"]>;
    private readonly declared: Set<string>;
    /** The variables of the views around the node that is visited. */
    private readonly scopes: string[][] = [];
    /** Reads and calls that are a step of a chain already noted. */
    private readonly taken = new WeakSet<AST>();

    constructor(lines: Lines, matcher: SelectorMatcher<number>, known: InstanceType<Ng["DomElementSchemaRegistry"]>, declared: Set<string>) {
      super();
      this.lines = lines;
      this.matcher = matcher;
      this.known = known;
      this.declared = declared;
    }

    override visitElement(element: TmplAstElement): void {
      const isKnown = ng.isNgContainer(element.name) || ng.isNgContent(element.name) || this.known.hasElement(element.name, []);
      this.element(element, element.startSourceSpan.start.offset, isKnown, element.attributes, element.inputs, element.outputs);
      super.visitElement(element);
    }

    override visitTemplate(template: TmplAstTemplate): void {
      const own = isWritten(ng, template);
      const attributes = (own ? [...template.templateAttrs, ...template.attributes] : template.templateAttrs).filter((a): a is TmplAstTextAttribute => a instanceof ng.TmplAstTextAttribute);
      const inputs = (own ? [...template.templateAttrs, ...template.inputs] : template.templateAttrs).filter((a): a is TmplAstBoundAttribute => a instanceof ng.TmplAstBoundAttribute);
      this.element(template, template.startSourceSpan.start.offset, true, attributes, inputs, own ? template.outputs : []);
      this.scopes.push(template.variables.map(v => v.name));
      super.visitTemplate(template);
      this.scopes.pop();
    }

    override visitForLoopBlock(block: TmplAstForLoopBlock): void {
      this.visit(block.expression);
      this.scopes.push([block.item.name, ...block.contextVariables.map(v => v.name)]);
      this.visitAllTemplateNodes(block.children);
      this.scopes.pop();
      block.empty?.visit(this);
    }

    override visitIfBlockBranch(block: TmplAstIfBlockBranch): void {
      if (block.expression) this.visit(block.expression);
      this.scopes.push(block.expressionAlias ? [block.expressionAlias.name] : []);
      this.visitAllTemplateNodes(block.children);
      this.scopes.pop();
    }

    override visitPipe(pipe: BindingPipe, context: unknown): void {
      this.pipes.push({ name: pipe.name, line: this.line(pipe.nameSpan.start) });
      super.visitPipe(pipe, context);
    }

    override visitPropertyRead(ast: PropertyRead, context: unknown): void {
      this.chain(ast);
      super.visitPropertyRead(ast, context);
    }

    override visitSafePropertyRead(ast: SafePropertyRead, context: unknown): void {
      this.chain(ast);
      super.visitSafePropertyRead(ast, context);
    }

    override visitCall(ast: Call, context: unknown): void {
      this.chain(ast);
      super.visitCall(ast, context);
    }

    override visitSafeCall(ast: SafeCall, context: unknown): void {
      this.chain(ast);
      super.visitSafeCall(ast, context);
    }

    private element(node: TmplAstElement | TmplAstTemplate, offset: number, isKnown: boolean, attributes: TmplAstTextAttribute[], inputs: TmplAstBoundAttribute[], outputs: TmplAstBoundEvent[]): void {
      const matches = new Set<number>();
      this.matcher.match(ng.createCssSelectorFromNode(node), (_selector, index) => matches.add(index));
      const binding = (b: { name: string; keySpan?: { start: { offset: number } } | undefined; sourceSpan: { start: { offset: number } } }) => ({ name: b.name, line: this.line((b.keySpan ?? b.sourceSpan).start.offset) });
      this.elements.push({
        line: this.line(offset), isKnown, matches: [...matches].sort((a, b) => a - b),
        inputs: [...attributes, ...inputs.filter(i => i.type === ng.BindingType.Property || i.type === ng.BindingType.TwoWay)].map(binding),
        outputs: outputs.filter(o => o.type === ng.ParsedEventType.Regular || o.type === ng.ParsedEventType.TwoWay).map(binding),
      });
    }

    /** Notes a chain of names once, at its last step: `order.customer.name` is one use with three steps. */
    private chain(ast: AST): void {
      if (this.taken.has(ast)) return;
      const steps: NameUse["steps"] = [];
      let start: AST | undefined;
      let node: AST = ast;
      for (;;) {
        this.taken.add(node);
        if (node instanceof ng.Call || node instanceof ng.SafeCall) {
          steps.unshift({ name: "", called: true, line: 0 });
          node = node.receiver;
        } else if (node instanceof ng.PropertyRead || node instanceof ng.SafePropertyRead) {
          steps.unshift({ name: node.name, called: false, line: this.line(node.nameSpan.start) });
          if (node.receiver instanceof ng.ImplicitReceiver || node.receiver instanceof ng.ThisReceiver) {
            start = node.receiver;
            break;
          }
          node = node.receiver;
        } else return;
      }
      // A call marks the name before it.
      const named: NameUse["steps"] = [];
      for (const step of steps) {
        if (step.name === "") {
          if (named.length > 0) named[named.length - 1]!.called = true;
        } else named.push(step);
      }
      if (named.length === 0) return;
      const first = named[0]!.name;
      const local = !(start instanceof ng.ThisReceiver) && (this.declared.has(first) || this.scopes.some(scope => scope.includes(first)));
      this.names.push({ line: named[0]!.line, local, steps: named });
    }

    private line(offset: number): number {
      return this.lines.of(offset);
    }
  };
}

/** `<ng-template>` written as such, not made from a `*` attribute. */
function isWritten(ng: Ng, template: TmplAstTemplate): boolean {
  return template.tagName === null || ng.isNgTemplate(template.tagName);
}
