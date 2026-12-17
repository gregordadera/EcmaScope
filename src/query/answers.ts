import { constructorIdOf, isIdLike, keyOfId, qualifiedNameOfId, withoutStatic } from "../model/ids.ts";
import { byId, isModule, nameOf, type Node, type QueryIndex, type Usage } from "./index.ts";
import { resolve, type Resolution } from "./resolve.ts";
import { ordinal } from "../text.ts";

/** What a query asks, after its arguments were checked. */
export type QueryRequest =
  | { tool: "find_symbol"; symbol: string; kind?: "type" | "member"; limit?: number }
  | { tool: "find_usages"; symbol: string; limit?: number }
  | { tool: "describe_symbol"; symbol: string };

export const QUERY_TOOLS = ["find_symbol", "find_usages", "describe_symbol"] as const;

/** How many items a list holds without `limit`, and at most. */
export const DEFAULT_LIMIT = 30;
export const MAX_LIMIT = 100;
/** An answer aims below the first and never passes the second: a list is cut visibly instead (konzept/07, 6.1). */
export const TARGET_BYTES = 8 * 1024;
export const MAX_BYTES = 16 * 1024;

/** A list as AICB and the contract of CodeCivitas write it: `count` items shown of `totalFound`. */
export interface Envelope<T> {
  items: T[];
  count: number;
  totalFound: number;
  truncated: boolean;
}

export function envelope<T>(all: T[], limit: number): Envelope<T> {
  const items = all.slice(0, limit);
  return { items, count: items.length, totalFound: all.length, truncated: all.length > items.length };
}

/** `exact`, or `lowerBound` with the reasons why there can be more than an answer says. */
export type Completeness = { state: "exact" } | { state: "lowerBound"; reasons: string[] };

/** A node as lists name it: where it is declared and what it is. */
export interface Item {
  id: string;
  kind: string;
  name: string;
  file: string;
  line: number;
  access: string;
  signature?: string;
  test?: true;
}

/** That the state an answer comes from is older than the code: how many inputs changed since. */
export interface Stale {
  changedFiles: number;
}

/** The answer to a query from the index of one state of a project; with `stale`, that state is older than the code. */
export function answer(index: QueryIndex, request: QueryRequest, stale?: Stale): object {
  const found = request.tool === "find_symbol" ? findSymbol(index, request) : request.tool === "find_usages" ? findUsages(index, request) : describeSymbol(index, request);
  if (!stale) return fitted(found);
  const { changedFiles } = stale, { note, ...rest } = found;
  const said = `${changedFiles} file${changedFiles === 1 ? "" : "s"} changed since this state; it is being refreshed. Lines in changed files may be off.`;
  return fitted({ stale: true, note: note === undefined ? said : `${said} ${note as string}`, changedFiles, ...rest });
}

// ---- find_symbol ----

function findSymbol(index: QueryIndex, { symbol, kind, limit = DEFAULT_LIMIT }: Extract<QueryRequest, { tool: "find_symbol" }>): Answer {
  const text = symbol.trim(), lower = text.toLowerCase();
  const wanted = (node: Node) => kind === undefined || (kind === "member") === (node.member !== undefined);
  let found: { node: Node; rank: number }[];
  if (isIdLike(text)) {
    // A form of an ID names what it names: what it resolves to, or its candidates.
    const resolved = resolve(index, text);
    found = ("found" in resolved ? [resolved.found] : "candidates" in resolved ? resolved.candidates : []).filter(wanted).map(node => ({ node, rank: 0 }));
  } else {
    // Type.member matches by the key, a bare name by the name.
    const byKey = text.includes(".");
    found = [];
    for (const node of index.nodes()) {
      if (!wanted(node)) continue;
      const name = byKey ? keyText(node) : nameOf(node).toLowerCase();
      if (name === undefined || name.startsWith("~")) continue;
      const rank = name === lower ? 0 : name.startsWith(lower) || byKey && name.endsWith(`.${lower}`) ? 1 : name.includes(lower) ? 2 : -1;
      if (rank >= 0) found.push({ node, rank });
    }
  }
  found.sort((a, b) => a.rank - b.rank || Number(index.isTest(a.node)) - Number(index.isTest(b.node))
    || Number(isPublic(b.node)) - Number(isPublic(a.node)) || byId(a.node.id, b.node.id));
  const symbols = envelope(found.map(f => itemOf(index, f.node)), limit);
  const completeness = completenessOfSearch(index);
  if (found.length > 0) return { symbols, completeness };
  const resolved = resolve(index, text), nearest = "nearest" in resolved ? resolved.nearest : undefined;
  const unread = notRead(index);
  return {
    note: `No ${kind ?? "symbol"} has a name that contains ${JSON.stringify(text)}.${nearest === undefined ? "" : ` The nearest declared name is ${nearest}.`}${unread.length > 0 ? ` Not searched: ${unread.join("; ")}.` : ""}`,
    resolved: false, ...(nearest === undefined ? {} : { nearest }), symbols, completeness,
  };
}

/** The key of a node in lower case, a static one as a caller writes it, as a text to search in; nothing for a module. */
function keyText(node: Node): string | undefined {
  const key = keyOfId(node.id);
  return key === undefined ? undefined : withoutStatic(key).toLowerCase();
}

/** What a search did not look through: files of the project that are not in the model. */
function completenessOfSearch(index: QueryIndex): Completeness {
  const unread = notRead(index);
  return unread.length === 0 ? { state: "exact" } : { state: "lowerBound", reasons: unread.map(r => `${r}.`) };
}

/** What the analysis said is missing from the model, in short: the first sentence of those warnings, without the list of files. */
function notRead(index: QueryIndex): string[] {
  return index.model.warnings.filter(w => /\b(missing|not read)\b/.test(w) && !/relations|import|installed|template/.test(w))
    .map(w => w.split(/: |\. /)[0]!.replace(/\.$/, "")).slice(0, 3);
}

// ---- find_usages ----

/** The lines a relation keeps at most: MAX_LINES in src/limits.ts, which this layer does not read. */
export const LINES_KEPT = 20;

/** A user of a symbol as find_usages lists it: where its declaration begins, and where in that file it uses the symbol. */
export interface UsageItem {
  id: string;
  file: string;
  line: number;
  kind: string;
  count: number;
  lines?: number[];
  /** More places than the lines shown, at most this many. */
  moreLines?: number;
  /** The member of a type above it that the call names: it reaches the symbol only if the value is of its type. */
  via?: string;
  test?: true;
}

interface Counted {
  production: number;
  tests: number;
}

function findUsages(index: QueryIndex, { symbol, limit = DEFAULT_LIMIT }: Extract<QueryRequest, { tool: "find_usages" }>): Answer {
  const resolved = resolve(index, symbol);
  if (!("found" in resolved)) return unresolved(index, resolved, symbol, limit);
  const node = resolved.found;
  const { direct, indirect, possible, implementations } = usersOf(index, node);
  const notes: string[] = [];
  if (direct.length === 0) notes.push(nothingUses(index));
  if (possible.items.length > 0) {
    const via = [...new Set(possible.items.map(p => p.via!))];
    notes.push(`${possible.users.size} more reach it through ${via.map(shortId).join(", ")}: they call whatever implements ${via.length === 1 ? "it" : "them"}, and are not counted as its users.`);
  }
  if (implementations.length > 0) notes.push(`${implementations.length} member${implementations.length === 1 ? "" : "s"} of types that extend or implement its type have its name: a change of it concerns them too.`);
  if (isPublic(node)) notes.push("Exported by its package: code outside this project can use it as well.");
  return {
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    symbol: itemOf(index, node),
    completeness: completenessOf(index, node),
    users: { direct: counted(index, direct.map(d => d.id)), indirect: counted(index, indirect), possible: counted(index, [...possible.users]) },
    usedBy: envelope(direct, limit),
    ...(possible.items.length > 0 ? { possible: envelope(possible.items, limit) } : {}),
    ...(implementations.length > 0 ? { implementations: envelope(implementations.map(n => itemOf(index, n)), limit) } : {}),
  };
}

/** The answer for a symbol that names no node, or several. */
function unresolved(index: QueryIndex, resolved: Exclude<Resolution, { found: Node }>, symbol: string, limit: number): Answer {
  if ("candidates" in resolved) {
    return { note: "Several symbols match. Pass one of the ids as symbol.", resolved: false, candidates: envelope(resolved.candidates.map(n => itemOf(index, n)), limit) };
  }
  const { nearest } = resolved;
  return {
    note: `Nothing is declared as ${JSON.stringify(symbol)}.${nearest === undefined ? "" : ` The nearest declared name is ${nearest}.`} Use find_symbol to search by a part of the name.`,
    resolved: false, ...(nearest === undefined ? {} : { nearest }),
  };
}

/**
 * Who uses a node (konzept/07, 6.4, V10). Direct: a relation of their code leads to it, or for a type to its constructor.
 * Indirect: who uses those, and so on; code at the top of a module passes nothing on, and nobody is a user of a member for
 * naming its type. Possible: users of a member of the same name in a type that the node's type extends or implements, as
 * its code writes it: a call through an interface or a base class reaches whatever implements it. Implementations: members
 * of the same name in the types below.
 */
export function usersOf(index: QueryIndex, node: Node): { direct: UsageItem[]; indirect: string[]; possible: { items: UsageItem[]; users: Set<string> }; implementations: Node[] } {
  const targets = targetsOf(index, node);
  const direct = items(index, targets.flatMap(t => index.usedBy(t)));
  const directIds = new Set(direct.map(d => d.id));
  const seen = new Set([...targets, ...directIds]);
  const indirect: string[] = [];
  const open = direct.map(d => d.id).filter(id => passesOn(index, id));
  while (open.length > 0) {
    const id = open.pop()!;
    for (const target of targetsOf(index, index.node(id)!)) for (const user of index.userIds(target)) {
      if (seen.has(user)) continue;
      seen.add(user);
      indirect.push(user);
      if (passesOn(index, user)) open.push(user);
    }
  }
  const possible = { items: [] as UsageItem[], users: new Set<string>() };
  const implementations: Node[] = [];
  if (node.member) {
    for (const above of sameNamed(index, node, index.parentsOf.bind(index))) {
      for (const item of items(index, index.usedBy(above.id))) {
        if (directIds.has(item.id)) continue;
        possible.items.push({ ...item, via: above.id });
        possible.users.add(item.id);
      }
    }
    possible.items.sort(byUse);
    implementations.push(...sameNamed(index, node, index.childrenOf.bind(index)));
  }
  return { direct, indirect, possible, implementations };
}

/** A type is reached through its constructor as well: `new Cart()` calls it, where it is written. */
function targetsOf(index: QueryIndex, node: Node): string[] {
  if (node.member || isModule(node.type)) return [node.id];
  const start = constructorIdOf(node.type.qualifiedName);
  return index.node(start) ? [node.id, start] : [node.id];
}

/** Whether who uses this node uses what it uses: not so for code at the top of a module, which runs once as it is loaded. */
function passesOn(index: QueryIndex, id: string): boolean {
  const node = index.node(id)!;
  return node.member ? node.member.nativeKind !== "module body" : !isModule(node.type);
}

/** Members of the same name and the same kind of static in the types `next` leads to, step by step. */
function sameNamed(index: QueryIndex, node: Node, next: (type: string) => string[]): Node[] {
  const member = node.member!, isStatic = member.modifiers?.includes("static") ?? false;
  const found: Node[] = [], seen = new Set([node.type.id]), open = [...next(node.type.id)];
  while (open.length > 0) {
    const type = open.shift()!;
    if (seen.has(type)) continue;
    seen.add(type);
    const same = index.membersOfType(type).find(m => m.name === member.name && (m.modifiers?.includes("static") ?? false) === isStatic);
    if (same) found.push(index.node(same.id)!);
    open.push(...next(type));
  }
  return found;
}

/** One item per user, file and kind, however many targets they lead to; production first, then by count. */
function items(index: QueryIndex, usages: Usage[]): UsageItem[] {
  const merged = new Map<string, { usage: Usage; count: number; lines: number[] | undefined }>();
  for (const u of usages) {
    const key = `${u.user}\0${u.file}\0${u.kind}`, known = merged.get(key);
    if (!known) merged.set(key, { usage: u, count: u.count, lines: u.lines && [...u.lines] });
    else {
      known.count += u.count;
      if (u.lines) known.lines = [...new Set([...known.lines ?? [], ...u.lines])].sort((a, b) => a - b).slice(0, LINES_KEPT);
    }
  }
  return [...merged.values()].map(({ usage, count, lines }) => {
    const user = index.node(usage.user)!;
    const { file, line } = placeOf(user, usage.file);
    const more = lines && lines.length >= LINES_KEPT && count > lines.length ? count - lines.length : 0;
    return {
      id: user.id, file, line, kind: usage.kind, count, ...(lines ? { lines } : {}), ...(more > 0 ? { moreLines: more } : {}),
      ...(index.isTest(user) ? { test: true as const } : {}),
    };
  }).sort(byUse);
}

function byUse(a: UsageItem, b: UsageItem): number {
  return Number(a.test === true) - Number(b.test === true) || b.count - a.count || byId(a.id, b.id) || ordinal(a.file, b.file) || ordinal(a.kind, b.kind);
}

function counted(index: QueryIndex, ids: string[]): Counted {
  const users = new Set(ids);
  let tests = 0;
  for (const id of users) if (index.isTest(index.node(id)!)) tests++;
  return { production: users.size - tests, tests };
}

/**
 * What was looked through when nothing uses a node, and what was not: a zero is what the analysis found, never that
 * nothing uses it (how many places carry the name is counted only after 0.1, konzept/a3/nach-0.1.md).
 */
function nothingUses(index: QueryIndex): string {
  const { filesWithRelations, filesRelated } = index.gaps;
  return `No relation in the project leads to it: ${filesRelated} files were related, ${filesWithRelations} of them use something. `
    + "Uses by text (a name in a string or a configuration file), by a name computed at run time, or from outside the project are not seen.";
}

/** Why an answer about a node may miss users, from what the analysis found. */
function completenessOf(index: QueryIndex, node: Node): Completeness {
  const { filesWithoutRelations, missingModules, calls } = index.gaps;
  const reasons: string[] = [];
  if (filesWithoutRelations > 0) reasons.push(`${filesWithoutRelations} file${filesWithoutRelations === 1 ? " has" : "s have"} no relations: the compiler gave up on ${filesWithoutRelations === 1 ? "it" : "them"} or took too long.`);
  const blind = calls.untyped + calls.computed;
  if (node.member && blind > 0) reasons.push(`${blind} of ${calls.all} calls in the project are on values of unknown type or by names computed at run time; some may be this one.`);
  if (missingModules > 0) reasons.push(`${missingModules} import${missingModules === 1 ? " leads" : "s lead"} to no file.`);
  if (node.type.kind === "interface") reasons.push("Classes and objects that fit an interface by its shape alone, without implements or a written type, are not found.");
  return reasons.length === 0 ? { state: "exact" } : { state: "lowerBound", reasons };
}

/** An ID without its package, for a sentence. */
function shortId(id: string): string {
  return id.slice(id.indexOf("|") + 1);
}

// ---- describe_symbol ----

/** Members a description lists at most, and the users and targets it names at most (konzept/07, 6.5). */
export const MEMBERS_SHOWN = 40;
export const TOP_SHOWN = 10;

function describeSymbol(index: QueryIndex, { symbol }: Extract<QueryRequest, { tool: "describe_symbol" }>): Answer {
  const resolved = resolve(index, symbol);
  if (!("found" in resolved)) return unresolved(index, resolved, symbol, DEFAULT_LIMIT);
  const node = resolved.found, { type, member } = node;
  const { file, line } = placeOf(node);
  const { direct, indirect, possible } = usersOf(index, node);
  const own = new Set([node.id, ...(member ? [] : index.membersOfType(type.id).map(m => m.id))]);
  const said = member ?? type;
  const span = member ? { start: member.start, end: member.end, code: member.loc }
    : { start: line, end: type.files.find(f => f.path === file)!.end, code: type.metrics.loc };
  return {
    ...(direct.length === 0 ? { note: nothingUses(index) } : {}),
    symbol: { id: node.id, qualifiedName: qualifiedNameOfId(node.id),
      kind: kindOf(node), name: member ? member.name : type.name, access: said.access, project: index.project(type.project)?.name ?? type.project },
    file, line, span,
    ...(!member && type.files.length > 1 ? { files: type.files.map(f => ({ file: f.path, start: f.start, end: f.end })) } : {}),
    ...(said.summary ? { summary: said.summary } : {}),
    ...(said.notes?.length ? { notes: said.notes.map(n => ({ kind: n.kind, ...(n.text ? { text: n.text } : {}), ...(n.via ? { via: n.via } : {}), file: type.files[n.file]?.path ?? file, line: n.line })) } : {}),
    ...(said.aiTags && Object.keys(said.aiTags).length > 0 ? { aiTags: said.aiTags } : {}),
    ...(said.modifiers?.length ? { modifiers: said.modifiers } : {}),
    ...(!member && type.role ? { role: type.role } : {}),
    ...(!member && type.generated ? { generated: true } : {}),
    ...(member
      ? { ...(member.signature ? { signature: member.signature } : {}), ...(member.complexity === undefined ? {} : { complexity: member.complexity }), type: type.id }
      : {
        members: envelope([...index.membersOfType(type.id)].sort((a, b) => a.start - b.start || byId(a.id, b.id)).map(m => itemOf(index, index.node(m.id)!)), MEMBERS_SHOWN),
        inherits: index.parentsOf(type.id),
        inheritedBy: envelope(index.childrenOf(type.id).map(id => itemOf(index, index.node(id)!)), MEMBERS_SHOWN),
      }),
    uses: usesOf(index, own),
    users: { direct: counted(index, direct.map(d => d.id)), indirect: counted(index, indirect), possible: counted(index, [...possible.users]) },
    ...(member ? {} : { usersOfMembers: counted(index, [...own].filter(id => id !== node.id).flatMap(id => index.userIds(id)).filter(id => !own.has(id))) }),
    usedBy: { top: direct.slice(0, TOP_SHOWN).map(({ lines: _, moreLines: __, ...u }) => u) },
    completeness: completenessOf(index, node),
    next: "find_usages lists every user with its lines.",
  };
}

/** What the code of a node uses, its own members left out: one entry per target and kind, the most used first. */
function usesOf(index: QueryIndex, own: Set<string>): { count: number; top: { id: string; kind: string; count: number }[] } {
  const used = new Map<string, { id: string; kind: string; count: number }>();
  for (const id of own) for (const u of index.uses(id)) {
    if (own.has(u.target)) continue;
    const key = `${u.target}\0${u.kind}`, known = used.get(key);
    if (known) known.count += u.count;
    else used.set(key, { id: u.target, kind: u.kind, count: u.count });
  }
  const all = [...used.values()].sort((a, b) => b.count - a.count || byId(a.id, b.id) || ordinal(a.kind, b.kind));
  return { count: all.length, top: all.slice(0, TOP_SHOWN) };
}

// ---- common ----

/** Where a node is declared and what it is, as every list names it. */
export function itemOf(index: QueryIndex, node: Node): Item {
  const { file, line } = placeOf(node);
  const signature = node.member?.signature;
  return {
    id: node.id, kind: kindOf(node), name: node.member ? node.member.name : node.type.name, file, line,
    access: node.member?.access ?? node.type.access, ...(signature ? { signature } : {}), ...(index.isTest(node) ? { test: true as const } : {}),
  };
}

/** Where a node's declaration begins; of a type declared in several files, the first. */
export function placeOf(node: Node, path?: string): { file: string; line: number } {
  if (node.member) return { file: node.type.files[node.member.file]?.path ?? node.type.files[0]!.path, line: node.member.start };
  const part = node.type.files.find(f => f.path === path) ?? node.type.files[0]!;
  return { file: part.path, line: isModule(node.type) ? 1 : part.start };
}

/** Whether its package gives it to others: a member then, and the type it belongs to. */
export function isPublic(node: Node): boolean {
  // A module is only where its declarations stand: what it offers is told by each of them.
  if (node.member) return node.member.access === "public" && (isModule(node.type) || node.type.access === "public");
  return node.type.access === "public";
}

export function kindOf(node: Node): string {
  return node.member ? node.member.nativeKind ?? node.member.kind : node.type.nativeKind ?? node.type.kind;
}

/** An answer: an object whose lists are envelopes. `note` stands first, so that a text cut short keeps it. */
type Answer = Record<string, unknown>;

/**
 * The answer with its note first, and short enough: while its text is longer than MAX_BYTES, the longest list loses items,
 * and says so with `truncated` and `totalFound`. Nothing is left out without a word.
 */
export function fitted(answer: Answer): Answer {
  const { note, stale, changedFiles, ...rest } = answer;
  const ordered: Answer = {
    ...(stale === undefined ? {} : { stale }), ...(note === undefined ? {} : { note }), ...(changedFiles === undefined ? {} : { changedFiles }), ...rest,
  };
  const lists = envelopes(ordered);
  for (let text = JSON.stringify(ordered); Buffer.byteLength(text) > MAX_BYTES;) {
    const longest = lists.filter(l => l.items.length > 0).sort((a, b) => JSON.stringify(b.items).length - JSON.stringify(a.items).length)[0];
    if (!longest) break;
    // Cut by what is too much, at least one item.
    const share = (Buffer.byteLength(text) - MAX_BYTES) / Math.max(1, Buffer.byteLength(JSON.stringify(longest.items)));
    longest.items.splice(Math.max(longest.items.length - Math.max(1, Math.ceil(longest.items.length * share)), 0));
    longest.count = longest.items.length;
    longest.truncated = longest.totalFound > longest.count;
    text = JSON.stringify(ordered);
  }
  return ordered;
}

function envelopes(value: unknown, found: Envelope<unknown>[] = []): Envelope<unknown>[] {
  if (value === null || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const v of value) envelopes(v, found);
    return found;
  }
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.items) && typeof record.totalFound === "number") found.push(record as unknown as Envelope<unknown>);
  for (const v of Object.values(record)) envelopes(v, found);
  return found;
}
