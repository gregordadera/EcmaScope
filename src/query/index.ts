import { linesOf, type Analysis } from "../analysis.ts";
import { baseOf, baseOfId, keyOfId, nodeId, withoutStatic } from "../model/ids.ts";
import type { Model, ModelMember, ModelProject, ModelType } from "../model/model.ts";
import { ordinal } from "../text.ts";

/** A relation as the facts hold it. */
type FileRelations = Analysis["related"]["files"][number];
type Relation = FileRelations["relations"][number];
export type UsageKind = Relation["kind"];

/** A node of the model: a type (modules among them) or a member. */
export type Node = { id: string; type: ModelType; member?: undefined } | { id: string; type: ModelType; member: ModelMember };

/** One relation of the facts between two nodes of the model, seen from either end. */
export interface Usage {
  /** The node whose code it is. */
  user: string;
  /** The node it leads to. */
  target: string;
  /** The file of the facts that holds it. */
  file: string;
  kind: UsageKind;
  count: number;
  /** Distinct lines in `file`, or in the file of the user's declaration for a template; absent where it has no place in code. */
  lines: number[] | undefined;
}

/**
 * What queries read: the model of a session, and its relations by either end, from the facts of the analysis with the same
 * functions for IDs as the model (`baseOf`, `nodeId`). A relation counts here exactly where it counts in the model: both ends
 * are nodes of the model, and they are not the same one. Derived, never a second source: it is made again after every
 * analysis. Kept compact: the relations of the largest projects number millions.
 */
export class QueryIndex {
  readonly model: Model;
  private readonly types = new Map<string, ModelType>();
  private readonly members = new Map<string, ModelMember>();
  private readonly projects = new Map<string, ModelProject>();
  /** Every node, by its position. */
  private readonly ids: string[] = [];
  private readonly position = new Map<string, number>();
  /** Per relation kept: who, what, in which file, and where in that file's relations. */
  private readonly users: Int32Array;
  private readonly targets: Int32Array;
  private readonly files: Int32Array;
  private readonly at: Int32Array;
  /** The facts of each file, by the position the arrays above give. */
  private readonly facts: FileRelations[];
  private readonly paths: string[];
  /** Relations by target and by user: positions into the arrays above, grouped by node. */
  private readonly byTarget: Grouped;
  private readonly byUser: Grouped;
  /** The members of each type, and the types each one inherits from by a written extends or implements. */
  private readonly membersOf = new Map<string, ModelMember[]>();
  private readonly parents = new Map<string, string[]>();
  private readonly children = new Map<string, string[]>();
  private byName: Map<string, string[]> | undefined;
  private byKey: Map<string, string[]> | undefined;
  /** What tells whether an answer can be complete. */
  readonly gaps: Gaps;

  constructor(model: Model, analysis: Analysis) {
    this.model = model;
    for (const p of model.projects) this.projects.set(p.id, p);
    for (const t of model.types) this.add(t.id), this.types.set(t.id, t);
    for (const m of model.members) {
      this.add(m.id);
      this.members.set(m.id, m);
      const list = this.membersOf.get(m.type);
      if (list) list.push(m);
      else this.membersOf.set(m.type, [m]);
    }
    for (const e of model.edges) if (e.kind === "inherit") {
      push(this.parents, e.from, e.to);
      push(this.children, e.to, e.from);
    }

    const bases = new Map(analysis.project.files.map(f => [f.path, baseOf(f.package.name, f.pathInPackage)]));
    const idOf = (path: string, key: string) => {
      const base = bases.get(path);
      if (base === undefined) return -1;
      return this.position.get(nodeId(base, key)) ?? -1;
    };
    const users: number[] = [], targets: number[] = [], files: number[] = [], at: number[] = [];
    this.facts = [];
    this.paths = [];
    let filesWithRelations = 0;
    for (const f of analysis.related.files) {
      const file = this.paths.push(f.path) - 1;
      this.facts.push(f);
      if (f.relations.length > 0) filesWithRelations++;
      f.relations.forEach((r, i) => {
        const from = idOf(f.path, r.from), to = idOf(r.to.path, r.to.key);
        if (from < 0 || to < 0 || from === to) return;
        users.push(from);
        targets.push(to);
        files.push(file);
        at.push(i);
      });
    }
    this.users = Int32Array.from(users);
    this.targets = Int32Array.from(targets);
    this.files = Int32Array.from(files);
    this.at = Int32Array.from(at);
    this.byTarget = group(this.targets, this.ids.length);
    this.byUser = group(this.users, this.ids.length);

    const calls = { all: 0, untyped: 0, computed: 0 };
    for (const f of analysis.related.files) {
      for (const n of Object.values(f.calls)) calls.all += n;
      calls.untyped += f.calls.untyped + f.calls.missing + f.calls.result;
      calls.computed += f.calls.computed;
    }
    this.gaps = {
      filesWithoutRelations: analysis.related.unrelated.length + analysis.related.slow.length,
      filesWithRelations,
      filesRelated: analysis.related.files.length,
      missingModules: analysis.related.files.reduce((n, f) => n + f.missingModules.length, 0),
      calls,
    };
  }

  private add(id: string): void {
    this.position.set(id, this.ids.push(id) - 1);
  }

  /** A node of the model by its ID. */
  node(id: string): Node | undefined {
    const member = this.members.get(id);
    if (member) return { id, type: this.types.get(member.type)!, member };
    const type = this.types.get(id);
    return type && { id, type };
  }

  /** Every node, types first. */
  *nodes(): Generator<Node> {
    for (const type of this.model.types) yield { id: type.id, type };
    for (const member of this.model.members) yield { id: member.id, type: this.types.get(member.type)!, member };
  }

  project(id: string): ModelProject | undefined {
    return this.projects.get(id);
  }

  /** Whether a node belongs to a project of tests. */
  isTest(node: Node): boolean {
    return this.projects.get(node.type.project)?.isTest === true;
  }

  /** The relations that lead to a node. */
  usedBy(id: string): Usage[] {
    return this.usages(this.byTarget, id);
  }

  /** The relations of a node's own code. */
  uses(id: string): Usage[] {
    return this.usages(this.byUser, id);
  }

  /** Who has a relation to a node, without making the relations: a user once per relation. */
  userIds(id: string): string[] {
    const at = this.position.get(id);
    if (at === undefined) return [];
    const found: string[] = [];
    for (let i = this.byTarget.start[at]!; i < this.byTarget.start[at + 1]!; i++) found.push(this.ids[this.users[this.byTarget.order[i]!]!]!);
    return found;
  }

  /** How many relations lead to a node, without making them. */
  usedByCount(id: string): number {
    const at = this.position.get(id);
    return at === undefined ? 0 : this.byTarget.start[at + 1]! - this.byTarget.start[at]!;
  }

  private usages(grouped: Grouped, id: string): Usage[] {
    const at = this.position.get(id);
    if (at === undefined) return [];
    const found: Usage[] = [];
    for (let i = grouped.start[at]!; i < grouped.start[at + 1]!; i++) {
      found.push(this.usage(grouped.order[i]!));
    }
    return found;
  }

  /** Every relation kept, for a comparison with the model. */
  *all(): Generator<Usage> {
    for (let k = 0; k < this.at.length; k++) yield this.usage(k);
  }

  /** Relation `k` of those kept, with its lines. */
  private usage(k: number): Usage {
    const facts = this.facts[this.files[k]!]!, r: Relation = facts.relations[this.at[k]!]!;
    return { user: this.ids[this.users[k]!]!, target: this.ids[this.targets[k]!]!, file: facts.path, kind: r.kind, count: r.count, lines: linesOf(facts, this.at[k]!) };
  }

  membersOfType(id: string): ModelMember[] {
    return this.membersOf.get(id) ?? [];
  }

  /** The types a type extends or implements, as its code writes it. */
  parentsOf(id: string): string[] {
    return this.parents.get(id) ?? [];
  }

  /** The types that extend or implement a type, as their code writes it. */
  childrenOf(id: string): string[] {
    return this.children.get(id) ?? [];
  }

  /** IDs by the written name: of a type without its type parameters, of a member, of a module the name of its file. */
  named(name: string): string[] {
    this.byName ??= this.groupBy(node => [nameOf(node)]);
    return this.byName.get(name) ?? [];
  }

  /** IDs by their key, what stands after the `#`; a static member also without the end that says so. */
  keyed(key: string): string[] {
    this.byKey ??= this.groupBy(node => {
      const key = keyOfId(node.id);
      return key === undefined ? [] : withoutStatic(key) === key ? [key] : [key, withoutStatic(key)];
    });
    return this.byKey.get(key) ?? [];
  }

  /** Every distinct written name, for the nearest one to a name that is not there. */
  names(): IterableIterator<string> {
    this.byName ??= this.groupBy(node => [nameOf(node)]);
    return this.byName.keys();
  }

  private groupBy(keysOf: (node: Node) => string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    for (const node of this.nodes()) for (const key of keysOf(node)) push(map, key, node.id);
    return map;
  }
}

/** What tells whether an answer can be complete, from what the analysis found. */
export interface Gaps {
  /** Files the compiler gave up on or took too long for: they have no relations. */
  filesWithoutRelations: number;
  /** Files with at least one relation, and all files that were related: what a query looked through. */
  filesWithRelations: number;
  filesRelated: number;
  /** Imports that lead to no file. */
  missingModules: number;
  /** Calls in the project; on values of unknown type (any, an import that leads nowhere, what another call returns); by computed names. */
  calls: { all: number; untyped: number; computed: number };
}

export { baseOfId, keyOfId };

/** The name a node is written with: a type without its type parameters, a member as written, a module as its file. */
export function nameOf(node: Node): string {
  if (node.member) return node.member.name;
  if (isModule(node.type)) return baseOfId(node.id).split("/").at(-1)!.split("|").at(-1)!;
  return node.type.name.replace(/<.*$/s, "");
}

export function isModule(type: ModelType): boolean {
  return type.nativeKind === "module";
}

/** Positions grouped by the node at each: those of node n are `order[start[n]]` up to `order[start[n + 1]]`. */
interface Grouped {
  start: Int32Array;
  order: Int32Array;
}

function group(keys: Int32Array, nodes: number): Grouped {
  const start = new Int32Array(nodes + 1);
  for (const k of keys) start[k + 1]!++;
  for (let i = 0; i < nodes; i++) start[i + 1]! += start[i]!;
  const next = start.slice(0, nodes), order = new Int32Array(keys.length);
  for (let i = 0; i < keys.length; i++) order[next[keys[i]!]!++] = i;
  return { start, order };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** IDs in the order answers list them. */
export function byId(a: string, b: string): number {
  return a.length - b.length || ordinal(a, b);
}
