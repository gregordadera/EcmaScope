import type { FileRelations, Place } from "../compiler/facts.ts";
import { ordinal } from "../text.ts";
import type { EdgesAnalysis, MemberEdges, ModelEdge, ModelMember, ModelType } from "./model.ts";

/** Adds up what the files say: one relation for each pair of types and kind, and the same between members. */
export function edgesOf(
  files: FileRelations[], idOf: (place: Place) => string | undefined, types: ModelType[], members: ModelMember[],
): { edges: ModelEdge[]; memberEdges: MemberEdges } {
  const typeOf = new Map([...types.map(t => [t.id, t.id] as const), ...members.map(m => [m.id, m.type] as const)]);
  const position = new Map(members.map((m, i) => [m.id, i]));
  const edges = new Map<string, ModelEdge>(), rows = new Map<string, [number, number, number, number]>();
  for (const { path, relations } of files) for (const r of relations) {
    const from = idOf({ path, key: r.from }), to = idOf(r.to);
    if (from === undefined || to === undefined || from === to) continue;
    const a = typeOf.get(from)!, b = typeOf.get(to)!;
    if (a !== b) {
      const key = `${a}\n${b}\n${r.kind}`, known = edges.get(key);
      if (known) known.count += r.count;
      else edges.set(key, { from: a, to: b, kind: r.kind, count: r.count });
    }
    const x = position.get(from), y = position.get(to), kind = KINDS.indexOf(r.kind);
    if (x === undefined || y === undefined || kind < 0) continue;
    const key = `${x} ${y} ${kind}`, known = rows.get(key);
    if (known) known[3] += r.count;
    else rows.set(key, [x, y, kind, r.count]);
  }
  return {
    edges: [...edges.values()].sort((a, b) => ordinal(a.from, b.from) || ordinal(a.to, b.to) || ordinal(a.kind, b.kind)),
    memberEdges: { kinds: KINDS, rows: [...rows.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) },
  };
}

const KINDS = ["call", "use"];

export const EDGES_ANALYSIS: EdgesAnalysis = {
  version: 1,
  limits: [
    "Only what the code says is a relation: call of a function, constructor, tag or JSX element; inherit of a written extends or implements; use of any other name. A class that merely fits an interface has no relation to it.",
    "A call through an interface leads to the interface, not to the classes that implement it.",
    "Calls on values of type any or unknown, of imports that lead nowhere (also path aliases that only a bundler knows), by names computed at run time and of what another call returns are not followed. warnings give the share of each.",
    "Calls of parameters and of functions declared inside another stay inside the function around them and have no relation.",
    "Packages that are not installed have no types: what their functions return is unknown, and so are calls on it.",
  ],
};

/** What templates of Angular do not show. Named only in a model whose project has templates. */
const TEMPLATE_LIMITS = [
  "A template relates from the member ~template of its component: elements and pipes call the component, directive or pipe of the project they fit, bindings use its inputs and outputs, and names use or call the members of the component they lead to.",
  "Variables a template declares itself (#ref, @let, let- of ng-template, the item of @for and its $index, as of @if, $event) have no relation, nor has what is reached through them.",
  "Elements, directives and pipes of libraries and of Angular itself have no relation. When more than one class of the project fits an element and the imports of the component or its module do not settle it, there is none either.",
  "host, hostDirectives and host listeners are not read, and components created at run time (ViewContainerRef.createComponent, dialogs, routes) are not seen from templates.",
  "Templates that are no written text or whose templateUrl lies outside the folder of the entry are not read. warnings name them.",
];

/** What Vue files do not show. Named only in a model whose project has some. */
const VUE_LIMITS = [
  "A Vue file relates from its functions, from the module for the rest of its scripts, and from the member ~template for its template: elements call the component they stand for, directives (v-focus) use the one of the file or project they name, and names in expressions use or call what they lead to.",
  "Components and directives registered globally (app.component, app.directive) or provided automatically by a framework or a plugin of the build (Nuxt, unplugin-vue-components) have no relation. warnings count the elements that lead nowhere.",
  "provide and inject are not followed, nor are slots from the component that fills them to the one that declares them.",
  "Without vue installed, a component written with options is read by its names: this.save and save in its template lead to the member save, an element to what its components option names.",
  "Vue files have no roles: pages of Vue Router or of Nuxt are not recognized.",
  "Templates in another language than HTML and templates in another file (<template src>) are not read. warnings name them.",
];

/** The limits of relations, with those of Angular templates and of Vue files when the project has some. */
export function edgesAnalysis(angular: boolean, vue = false): EdgesAnalysis {
  if (!angular && !vue) return EDGES_ANALYSIS;
  return { ...EDGES_ANALYSIS, limits: [...EDGES_ANALYSIS.limits, ...(angular ? TEMPLATE_LIMITS : []), ...(vue ? VUE_LIMITS : [])] };
}
