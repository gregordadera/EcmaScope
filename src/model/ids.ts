import { isMemberKey, isTypeKey, keyOf, memberKeyIn, STATIC } from "../compiler/keys.ts";
import { withoutExtension } from "../files.ts";
import { encoded } from "../text.ts";
import type { MembersAnalysis } from "./model.ts";

/**
 * IDs are built from written names alone:
 *
 *   p:<package>                        a package; its tests are p:<package>.test
 *   t:<package>|<module>               the module a file is
 *   t:<package>|<module>#<Type>        a type; nested ones as <Outer>.<Inner>
 *   m:<package>|<module>#<name>        a function, constant or variable of the module
 *   m:<package>|<module>#<Type>.<name> a member of a type, with (static) at its end when it is static
 *
 * The first `|` ends the package and the first `#` the module: both are escaped in what stands before them.
 */
export function escapePart(text: string): string {
  return encoded(text.normalize("NFC").replaceAll("%", "%25").replaceAll("#", "%23").replaceAll("|", "%7C"));
}

/**
 * The path of a file without its extension, so that turning utils.js into utils.ts or Cart.ts into Cart.tsx keeps all
 * IDs. Files that differ only in the extension (a.js with a.d.ts) are one module.
 */
export function moduleOf(path: string): string {
  return escapePart(withoutExtension(path));
}

/** The beginning of every ID of a file: its package and its module, `@example/shop|src/orders/cart`. */
export function baseOf(packageName: string, pathInPackage: string): string {
  return `${escapePart(packageName)}|${moduleOf(pathInPackage)}`;
}

/** The qualified name of a declaration of a file: the base, then its key after a `#`. The module's key is empty. */
export function qualifiedNameOf(base: string, key: string): string {
  return key === "" ? base : `${base}#${key}`;
}

/** The ID of a place the compiler process names (`t:Cart`, `m:Cart.add`, `t:` for the module) in a file whose IDs begin with `base`. */
export function nodeId(base: string, place: string): string {
  const qualifiedName = qualifiedNameOf(base, keyOf(place));
  return isTypeKey(place) ? typeId(qualifiedName) : memberId(qualifiedName);
}

export const projectId = (name: string): string => `p:${name}`;
export const typeId = (qualifiedName: string): string => `t:${qualifiedName}`;
export const memberId = (qualifiedName: string): string => `m:${qualifiedName}`;

// ---- reading IDs, for the queries ----

export { STATIC };

/** Whether a text is written as the ID of a type, a module or a member. */
export function isNodeId(text: string): boolean {
  return isTypeKey(text) || isMemberKey(text);
}

/** Whether a text is written as an ID or as a piece of one: with its prefix, or with the `|` after the package or the `#` before the key. */
export function isIdLike(text: string): boolean {
  return isNodeId(text) || text.includes("|") || text.includes("#");
}

export function isMemberId(id: string): boolean {
  return isMemberKey(id);
}

/** The ID without its `t:` or `m:`: the qualified name of a type, and what a member would have as one. */
export function qualifiedNameOfId(id: string): string {
  return keyOf(id);
}

/** What stands after the first `#` of an ID; nothing for a module. The package and the module escape theirs. */
export function keyOfId(id: string): string | undefined {
  const at = id.indexOf("#");
  return at < 0 ? undefined : id.slice(at + 1);
}

/** `pkg|module` of an ID, without its prefix and its key. */
export function baseOfId(id: string): string {
  const at = id.indexOf("#");
  return keyOf(at < 0 ? id : id.slice(0, at));
}

/** The key without the end of a static member: what a caller may write. */
export function withoutStatic(key: string): string {
  return key.endsWith(STATIC) ? key.slice(0, -STATIC.length) : key;
}

/** The ID of the static member of the same name. */
export function staticId(id: string): string {
  return `${id}${STATIC}`;
}

/** The ID the written constructor of a type has: `new Cart()` leads there. */
export function constructorIdOf(typeQualifiedName: string): string {
  return memberId(memberKeyIn(typeQualifiedName, "constructor", false));
}

export const MEMBERS_ANALYSIS: MembersAnalysis = {
  version: 1,
  ids: "Built from the name of the package, the path of the file in it and the written names. The path has no extension; %, # and | in it are written %25, %23 and %7C, and so are control characters.",
  typeIds: "A file is a module and has a type of its own, without a # in its ID. Type parameters are not part of an ID.",
  idForms: [
    { name: "module", form: "t:<package>|<module>", example: "t:@example/shop|src/orders/pricing" },
    { name: "type", form: "t:<package>|<module>#<Type>", example: "t:@example/shop|src/orders/cart#Cart" },
    { name: "member of a module", form: "m:<package>|<module>#<name>", example: "m:@example/shop|src/orders/pricing#calculateTotal" },
    { name: "member of a type", form: "m:<package>|<module>#<Type>.<name>", example: "m:@example/shop|src/orders/cart#Cart.add" },
    { name: "static member, member of a namespace", form: "m:<package>|<module>#<Type>.<name>(static)", example: "m:@example/shop|src/orders/cart#Cart.empty(static)" },
    { name: "without a name in the code", form: "~top, ~call, ~new, ~index, ~static, ~export, ~template, default", example: "m:@example/shop|src/main#~top" },
  ],
  stable: "The same for the same code on every machine, with or without installed packages. Moving or renaming a file or a declaration changes IDs. The rules may still change before version 0.1.0 of EcmaScope.",
  complexity: "1 plus the decisions in the code: if, loops, case, catch, ?:, &&, ||, ?? and their assignments. Overloads, and the two accessors of a property, are one member and add up. Absent: no code to measure.",
  signature: "The declaration without its body, decorators and comments, on one line. The value of a constant is left out; long ones end in an ellipsis.",
};
