/**
 * How a declaration is called within its file: the one place in the code for this part of the ID rule. docs/mapping.md
 * (section IDs) says it in public; src/model/ids.ts sets the package and the module before it.
 *
 * The key of a declaration is what stands after the `#` of its ID (`TypeFact.key`, `MemberFact.key`):
 *
 *   Cart                a declaration at the top of the module: a type, an object that holds code, a function, a constant
 *   Cart.Inner          a type declared inside another: a namespace, or a class merged with one
 *   Cart.add            a member of a type
 *   Cart.empty(static)  a static member, also of a namespace or of an object that holds code
 *   Cart.constructor    the constructor of a class
 *   Cart.~template      the template of a component: a reserved name, which no written name can be
 *
 * The compiler process names a place in a file (`Place.key`) by the key with `t:` for a type or `m:` for a member before it.
 * The module itself is `t:`, with an empty key: its ID has no `#`.
 */

/** The key of a declaration at the top of a module: its name. */
export function topKey(name: string): string {
  return name;
}

/** The key of a type declared inside another. */
export function innerKey(outer: string, name: string): string {
  return `${outer}.${name}`;
}

/** The end of the key of a static member. */
export const STATIC = "(static)";

/** The key of a member of a type. A static one says so: a class can have both `create` and `static create`. */
export function memberKeyIn(type: string, name: string, isStatic: boolean): string {
  return `${type}.${name}${isStatic ? STATIC : ""}`;
}

/** The name of the member that stands for the template of a component (Angular) or of a single-file component (Vue). */
export const TEMPLATE = "~template";

/** The key of the template of the type `type` (its key). */
export function templateKeyIn(type: string): string {
  return memberKeyIn(type, TEMPLATE, false);
}

/** The module, as a place: `t:`. */
export const MODULE_KEY = "t:";

/** A type as a place: `t:Cart`. */
export function typeKey(key: string): string {
  return `t:${key}`;
}

/** A member as a place: `m:Cart.add`. */
export function memberKey(key: string): string {
  return `m:${key}`;
}

/** The constructor of the class `type` (its key) as a place. */
export function constructorKey(type: string): string {
  return memberKey(memberKeyIn(type, "constructor", false));
}

export function isTypeKey(place: string): boolean {
  return place.startsWith("t:");
}

export function isMemberKey(place: string): boolean {
  return place.startsWith("m:");
}

/** The key of the declaration a place names: what follows `t:` or `m:`. Empty for the module. */
export function keyOf(place: string): string {
  return place.slice(2);
}
