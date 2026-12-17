import ts from "typescript";
import { memberKey, MODULE_KEY, typeKey } from "./keys.ts";
import { Reader, type Declaration } from "./read.ts";

/** Where a piece of code belongs in the model. */
export interface Owner {
  /** As in `Place`. */
  key: string;
  /** The type that holds it; a module holds itself. */
  holder: string;
}

const MODULE: Owner = { key: MODULE_KEY, holder: MODULE_KEY };

/** Says for every piece of code of a file which declaration of the model it belongs to. */
export class Owners {
  /** Nothing for a declaration that has no name. */
  private readonly nodes: Map<ts.Node, Owner | undefined>;
  private readonly keys: Set<string>;
  /** As in `FileFacts`. */
  readonly barrel: boolean;

  constructor(file: ts.SourceFile) {
    const reader = new Reader(file);
    const { declarations, barrel } = reader.read("", "");
    this.barrel = barrel;
    const owners = new Map<Declaration, Owner>();
    const visit = (d: Declaration, holder: string): void => {
      const key = d.what === "type" ? typeKey(d.key) : memberKey(d.key);
      owners.set(d, { key, holder });
      if (d.what === "type") for (const inner of [...d.members, ...d.types]) visit(inner, key);
    };
    for (const d of declarations) visit(d, MODULE.key);
    this.nodes = new Map([...reader.nodes].map(([node, d]) => [node, owners.get(d)]));
    this.keys = new Set([...owners.values()].map(o => o.key));
  }

  /** The declaration this node itself is. */
  at(node: ts.Node): Owner | undefined {
    return this.nodes.get(node);
  }

  /** The innermost declaration around a node, itself included. */
  around(node: ts.Node): Owner {
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      const owner = this.nodes.get(n);
      if (owner) return owner;
    }
    return MODULE;
  }

  /** The innermost declaration around a position of `file`, the file these owners were read from. */
  aroundPosition(file: ts.SourceFile, position: number): Owner {
    let node: ts.Node = file;
    for (;;) {
      const inner: ts.Node | undefined = ts.forEachChild(node, child => (child.getStart(file) <= position && position < child.end ? child : undefined));
      if (!inner) return this.around(node);
      node = inner;
    }
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }
}
