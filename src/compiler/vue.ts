/**
 * The tools for Vue single-file components. This is the only file that imports `@vue/*` and `@volar/*`, and it does so at
 * the first need: a project without a .vue file never loads them. They are given fixed options, never those of the project:
 * `vueCompilerOptions` can name plugins, and the tools load them as code: their functions that read a tsconfig are never called.
 * No object of these tools leaves this file.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import ts from "typescript";
import { branches } from "./measure.ts";
import { vueResolver, type Resolve } from "./vue-resolve.ts";

type LanguageCore = typeof import("@vue/language-core");
type Volar = typeof import("@volar/language-core");
type Shared = typeof import("@vue/shared");
type Dom = typeof import("@vue/compiler-dom");

/** What is loaded once. */
export interface VueTools {
  core: LanguageCore;
  volar: Volar;
  shared: Shared;
  dom: Dom;
  /** The folder of the declarations the generated code refers to. */
  types: string;
}

let loaded: VueTools | undefined;

/** Loads the tools once. */
export function loadVue(): VueTools {
  if (loaded) return loaded;
  const require = createRequire(import.meta.url);
  const core = require("@vue/language-core") as LanguageCore;
  const entry = require.resolve("@vue/language-core");
  // What the tools use themselves, from where they find it.
  const beside = createRequire(entry);
  return (loaded = {
    core,
    volar: beside("@volar/language-core") as Volar,
    shared: beside("@vue/shared") as Shared,
    dom: beside("@vue/compiler-dom") as Dom,
    types: join(dirname(entry), "types"),
  });
}

/** Whether this process has loaded the tools. */
export function isVueLoaded(): boolean {
  return loaded !== undefined;
}

// ---- reading a file ----

/** The language of a script block, by its `lang`. */
export type ScriptLang = "ts" | "tsx" | "js" | "jsx";

/** Whether the template of a Vue file was read, and why not. */
export type TemplateState = "read" | "none" | "other language" | "elsewhere";

/** What reading needs of a Vue file. Offsets count in the text of the file. */
export interface Sfc {
  /** The text of the file with all but the content of its script blocks as spaces; line breaks stay, so lines and offsets hold. */
  script: string;
  /** Absent without a script block that has content. */
  lang: ScriptLang | undefined;
  setup: boolean;
  /** What `<script src>` names, as written. */
  sources: string[];
  template: TemplateState;
  /** The content of the template without the blank around it; present when it was read. */
  body?: { start: number; end: number; complexity: number };
  /** Problems the parser found in the blocks and the template. */
  errors: number;
}

const NODE = { ELEMENT: 1, SIMPLE_EXPRESSION: 4, INTERPOLATION: 5, DIRECTIVE: 7 } as const;

/** Directives whose condition is a decision of the template. */
const DECIDING = new Set(["if", "else-if", "for"]);

/** Splits a Vue file into what reading needs. */
export function readSfc(text: string): Sfc {
  const { core } = loadVue();
  const { descriptor, errors } = core.parse(text);
  const src = (b: { attrs: Record<string, string | true> }) => b.attrs["src"];
  const blocks = [descriptor.script, descriptor.scriptSetup].filter(b => b !== null);
  const chars = text.replace(/[^\r\n]/g, " ").split("");
  for (const b of blocks) for (let i = b.loc.start.offset; i < b.loc.end.offset; i++) chars[i] = text[i]!;
  const written = blocks.filter(b => b.content.trim() !== "");
  const setup = descriptor.scriptSetup, lang = (setup && setup.content.trim() !== "" ? setup : written[0])?.lang;
  const template = descriptor.template;
  let state: TemplateState = "none", body: Sfc["body"];
  if (template && src(template) !== undefined) state = "elsewhere";
  else if (template && template.lang && template.lang !== "html") state = "other language";
  else if (template && template.content.trim() !== "") {
    const { content } = template, start = template.loc.start.offset;
    body = {
      start: start + content.length - content.trimStart().length,
      end: start + content.trimEnd().length,
      complexity: 1 + decisions(templateTree(text, start)),
    };
    state = "read";
  }
  return {
    script: chars.join(""),
    lang: written.length === 0 ? undefined : lang === "tsx" || lang === "jsx" || lang === "js" ? lang : lang === "ts" ? "ts" : "js",
    setup: setup !== null,
    sources: blocks.flatMap(b => { const named = src(b); return typeof named === "string" ? [named] : []; }),
    template: state,
    ...(body ? { body } : {}),
    errors: errors.length,
  };
}

/**
 * The tree of the template whose content starts at `start`, read as the tools read the file: every element a tag of its own,
 * blanks kept. The tools keep it to themselves.
 */
function templateTree(text: string, start: number): Node {
  const root = loadVue().dom.parse(text, { parseMode: "sfc", isNativeTag: () => true, isPreTag: () => true, comments: true, onError: () => {} }) as unknown as Node;
  const found = root.children?.find(n => n.type === NODE.ELEMENT && n.tag === "template" && n.children?.[0]?.loc?.start.offset === start);
  return found ?? { type: 0 };
}

/** A node of the tree of a template, as far as counting needs it. */
interface Node {
  type: number;
  tag?: string;
  name?: string;
  rawName?: string;
  loc?: { start: { offset: number }; end: { offset: number } };
  content?: string | Node;
  exp?: Node;
  props?: Node[];
  children?: Node[];
}

/**
 * The decisions of a template: `v-if`, `v-else-if` and `v-for`, and those in its expressions (`?:`, `&&`, `||`, `??`), counted
 * as in code. The expression of `v-for` and `v-slot` is no expression of code and is not looked into.
 */
function decisions(node: Node): number {
  let count = 0;
  const visit = (n: Node): void => {
    if (n.type === NODE.INTERPOLATION && typeof n.content === "object" && typeof n.content.content === "string") count += branchesOf(`(${n.content.content})`);
    for (const p of n.props ?? []) {
      if (p.type !== NODE.DIRECTIVE) continue;
      if (DECIDING.has(p.name!)) count++;
      if (p.name !== "for" && p.name !== "slot" && p.exp?.type === NODE.SIMPLE_EXPRESSION && typeof p.exp.content === "string") {
        count += branchesOf(p.name === "on" ? p.exp.content : `(${p.exp.content})`);
      }
    }
    for (const c of n.children ?? []) visit(c);
  };
  visit(node);
  return count;
}

/** The decisions in a piece of code of a template, as in a file. */
function branchesOf(code: string): number {
  return branches(ts.createSourceFile("", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
}

// ---- programs ----

/**
 * The folder the generated code names for the declarations it needs. A path with a drive is no absolute path to the tools,
 * so they are given this name, and the host of the programs reads the real folder in its place (`typesFile`).
 */
const TYPES_ROOT = "/ecmascope-vue-types";

/** A path the compiler forms from TYPES_ROOT: on Windows the drive of the file that names it stands before it. */
const TYPES_PATH = /^(?:[a-z]:)?\/ecmascope-vue-types\/([\w.-]+\.d\.ts)$/i;

/** Whether a path is the folder TYPES_ROOT: the compiler looks for a file named there only when its folder is there. */
export function isTypesFolder(path: string): boolean {
  return /^(?:[a-z]:)?\/ecmascope-vue-types\/?$/i.test(path);
}

/** The real file behind a path the generated code names (TYPES_ROOT); undefined for any other path. */
export function typesFile(path: string): string | undefined {
  const name = TYPES_PATH.exec(path)?.[1];
  return name === undefined ? undefined : join(loadVue().types, name).replaceAll("\\", "/");
}

/** What the plugin tells the compiler: @volar/typescript adds it to the type of a plugin, and that package is not used here. */
interface ForTypeScript {
  typescript: { getServiceScript(root: unknown): { code: import("@volar/language-core").VirtualCode; extension: string; scriptKind: ts.ScriptKind } | undefined };
}

/** What the compiler is given for a Vue file, and how a position in it leads back to the file. */
export interface Generated {
  /** The text of the file as blanks, then the code the tools made of it: what the compiler reads. */
  text: string;
  kind: ts.ScriptKind;
  extension: ".ts" | ".tsx" | ".js" | ".jsx";
  /** The text of the file. */
  source: string;
  /**
   * Where in the file the code at a position of `text` comes from; undefined where it is the tools' own. `loose`: also where
   * the tools repeat a name only to offer it for completion.
   */
  back(position: number, loose?: boolean): number | undefined;
}

/**
 * The tools for the Vue files of one request. They are given fixed options: Vue 3, `vue` as the library, and the types under
 * TYPES_ROOT. Nothing comes from the project: its `vueCompilerOptions` can name plugins, which the tools would load as code.
 * Each file is made once and let go by the tools at once; what is kept here goes with the request.
 */
export class VueFiles {
  private readonly read: (path: string) => string | undefined;
  private readonly made = new Map<string, Generated | undefined>();
  private readonly plugin: ReturnType<LanguageCore["createVueLanguagePlugin"]>;
  private readonly language: ReturnType<Volar["createLanguage"]>;

  private readonly canonical: (path: string) => string;

  /** `read` gives the text of a file inside the project, or nothing. */
  constructor(read: (path: string) => string | undefined, canonical: (path: string) => string) {
    const { core, volar } = loadVue();
    this.read = read;
    this.canonical = canonical;
    this.plugin = core.createVueLanguagePlugin<string>(ts, {}, core.getDefaultCompilerOptions(99, "vue", false, TYPES_ROOT), id => id);
    this.language = volar.createLanguage<string>([this.plugin], new Map(), () => {});
  }

  /** The code of a Vue file; nothing when it cannot be read. */
  generated(path: string): Generated | undefined {
    const key = this.canonical(path);
    if (!this.made.has(key)) this.made.set(key, this.make(path));
    return this.made.get(key);
  }

  private make(path: string): Generated | undefined {
    const source = this.read(path);
    if (source === undefined) return undefined;
    const script = this.language.scripts.set(path, ts.ScriptSnapshot.fromString(source), "vue");
    try {
      const service = script?.generated && (this.plugin as unknown as ForTypeScript).typescript.getServiceScript(script.generated.root);
      if (!script || !service) return undefined;
      const { snapshot } = service.code;
      const code = snapshot.getText(0, snapshot.getLength());
      const map = this.language.maps.get(service.code, script);
      const offset = source.length;
      return {
        text: source.replace(/[^\r\n]/g, " ") + code,
        kind: service.scriptKind,
        extension: service.extension as Generated["extension"],
        source,
        back: (position, loose = false) => {
          if (position < offset) return undefined;
          // Only what the tools mark as written there: they also repeat names, only to offer them for completion.
          for (const [at, mapping] of map.toSourceLocation(position - offset)) if (loose || isWrittenThere(mapping.data)) return at;
          return undefined;
        },
      };
    } finally {
      // The tools keep what they made in a table of their own, beyond this request.
      this.language.scripts.delete(path);
    }
  }

  /** The parts of the template of a Vue file that stand for something of the code; nothing without a template that was read. */
  template(path: string): TemplateParts | undefined {
    const made = this.generated(path);
    const sfc = made && readSfc(made.source);
    if (!made || !sfc?.body) return undefined;
    return { ...sfc.body, ...partsOf(templateTree(made.source, sfc.body.start - leading(made.source, sfc.body.start))) };
  }

  /**
   * Resolves a name that ends in `.vue` as the tools do: the compiler looks for `X.d.vue.ts`, and the tools answer for `X.vue`.
   * `host` is the host of the program; the tools ask it about files only.
   */
  resolver(host: ts.ModuleResolutionHost): Resolve {
    return vueResolver(host, path => this.generated(path)?.extension, path => ts.sys.getFileSize?.(path) ?? 0);
  }
}

/** What a mapping of the tools says about the code it leads to. */
interface CodeData {
  navigation?: unknown;
  semantic?: unknown;
  verification?: unknown;
}

function isWrittenThere(data: CodeData): boolean {
  return !!(data.navigation || data.semantic || data.verification);
}

/** Where the template stands, and its elements and directives that stand for something of the code. Offsets in the file. */
export interface TemplateParts {
  start: number;
  end: number;
  /** Elements that are no element of HTML, SVG or MathML and no element of Vue itself: where their name starts. */
  components: number[];
  /** Directives Vue does not know itself, `v-focus`: where their name starts, at `v-`. */
  directives: number[];
}

/** Elements of Vue itself. */
const OWN_ELEMENTS = new Set(["template", "slot", "component", "transition", "transition-group", "keep-alive", "teleport", "suspense"]);

function partsOf(tree: Node): Pick<TemplateParts, "components" | "directives"> {
  const { shared } = loadVue();
  const components: number[] = [], directives: number[] = [];
  const visit = (n: Node): void => {
    if (n.type === NODE.ELEMENT && n.tag !== undefined && n.loc) {
      const tag = n.tag;
      const isOwn = shared.isHTMLTag(tag) || shared.isSVGTag(tag) || shared.isMathMLTag(tag) || OWN_ELEMENTS.has(shared.hyphenate(tag));
      if (!isOwn) components.push(n.loc.start.offset + 1);
      for (const p of n.props ?? []) if (p.type === NODE.DIRECTIVE && p.name !== undefined && !shared.isBuiltInDirective(p.name) && p.loc && !/^[:@#.]/.test(p.rawName ?? "")) directives.push(p.loc.start.offset);
    }
    for (const c of n.children ?? []) visit(c);
  };
  for (const c of tree.children ?? []) visit(c);
  return { components, directives };
}

/** The blank before the content of a template that starts at `start` without it. */
function leading(text: string, start: number): number {
  let i = start;
  while (i > 0 && /\s/.test(text[i - 1]!)) i--;
  return start - i;
}
