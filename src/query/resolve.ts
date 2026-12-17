import { isMemberId, isNodeId, memberId, staticId, typeId, withoutStatic } from "../model/ids.ts";
import { baseOfId, byId, keyOfId, type Node, type QueryIndex } from "./index.ts";

/**
 * What `symbol` names, by the first of these forms that finds anything (konzept/07, 6.1):
 *
 *   m:@example/shop|src/orders/cart#Cart.add   the ID
 *   @example/shop|src/orders/cart#Cart.add     the qualifiedName: the ID without t: or m:
 *   orders/cart#Cart.add                       the end of the module's path, and the key
 *   orders/cart                                the end of a module's path
 *   Cart.add                                   the key: what stands after the # of the ID; (static) may be left out
 *   add                                        the written name, upper and lower case as written
 *
 * One node is an answer. More are candidates, never one of them guessed and never all of them as one. None: the nearest
 * written name, if there is one.
 */
export type Resolution =
  | { found: Node }
  | { candidates: Node[] }
  | { nearest: string | undefined };

export function resolve(index: QueryIndex, symbol: string): Resolution {
  const text = symbol.trim();
  for (const rule of RULES) {
    const ids = [...new Set(rule(index, text))];
    if (ids.length === 0) continue;
    const nodes = ids.map(id => index.node(id)!).filter(n => n !== undefined).sort((a, b) => byId(a.id, b.id));
    if (nodes.length === 1) return { found: nodes[0]! };
    if (nodes.length > 1) return { candidates: nodes };
  }
  return { nearest: nearest(index, lastName(text)) };
}

const RULES: ((index: QueryIndex, text: string) => string[])[] = [
  // The ID, also of a static member written without the end that says so.
  (index, text) => (isNodeId(text) ? exact(index, text) : []),
  (index, text) => (text.includes("|") ? [...exact(index, typeId(text)), ...exact(index, memberId(text))] : []),
  (index, text) => {
    const at = text.indexOf("#");
    if (at < 0) return [];
    const module = text.slice(0, at), key = text.slice(at + 1);
    return index.keyed(key).filter(id => endsAt(baseOfId(id), module));
  },
  (index, text) => {
    if (text.includes("#") || !text.includes("/")) return [];
    return index.named(text.split("/").at(-1)!).filter(id => keyOfId(id) === undefined && endsAt(baseOfId(id), text));
  },
  (index, text) => (text.includes(".") && !text.includes("#") ? index.keyed(text) : []),
  (index, text) => index.named(text),
];

function exact(index: QueryIndex, id: string): string[] {
  if (index.node(id)) return [id];
  return isMemberId(id) && withoutStatic(id) === id && index.node(staticId(id)) ? [staticId(id)] : [];
}

/** Whether the `pkg|module` of an ID ends with `tail` where a folder or the package begins. */
function endsAt(base: string, tail: string): boolean {
  if (base === tail) return true;
  return base.endsWith(tail) && "/|".includes(base[base.length - tail.length - 1]!);
}

/** The written name a text ends in: `add` of `Cart.add`, of `orders/cart#Cart.add` and of an ID. */
function lastName(text: string): string {
  const key = text.includes("#") ? text.slice(text.indexOf("#") + 1) : text.split("/").at(-1)!.split("|").at(-1)!;
  return key.replace(/\(static\)$/, "").split(".").at(-1)!;
}

/** The written name closest to `name`: the same in other case first, then the fewest edits, then the shortest. */
export function nearest(index: QueryIndex, name: string): string | undefined {
  if (name === "") return undefined;
  const lower = name.toLowerCase();
  let best: string | undefined, bestCost = Infinity;
  // More than half of a name changed is no near name.
  const most = Math.max(1, Math.floor(name.length / 2));
  for (const candidate of index.names()) {
    if (candidate.startsWith("~")) continue;
    const cost = candidate.toLowerCase() === lower ? 0 : distance(lower, candidate.toLowerCase(), Math.min(most, bestCost));
    if (cost < bestCost || cost === bestCost && best !== undefined && (candidate.length < best.length || candidate.length === best.length && candidate < best)) {
      best = candidate;
      bestCost = cost;
    }
  }
  return bestCost <= most ? best : undefined;
}

/** The edits that turn a into b, two letters swapped as one, or more than `limit` once that is certain. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let before: number[] = [], previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      let cost = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cost = Math.min(cost, before[j - 2]! + 1);
      row.push(cost);
      least = Math.min(least, cost);
    }
    if (least > limit) return limit + 1;
    before = previous;
    previous = row;
  }
  return previous[b.length]!;
}
