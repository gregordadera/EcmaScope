import ts from "typescript";
import { aiPairs, MEMBER_TAG_KEYS, NOTE_KINDS, TAG_ALIASES, TASK_KEYWORDS, TYPE_TAG_KEYS, type NoteKind } from "../notes.ts";
import { clean, shortened } from "../text.ts";
import type { MemberFact, NoteFact, TypeFact } from "./facts.ts";
import type { Lines } from "./measure.ts";

type Declaration = TypeFact | MemberFact;

/** Reads what the comments of a file say about the declarations a `Reader` found in it. */
export class Comments {
  private readonly file: ts.SourceFile;
  /** The declaration each piece of syntax became, as the reader found them. */
  private readonly nodes: Map<ts.Node, Declaration>;
  private readonly lines: Lines;
  /** The statement whose comments speak for a declaration, as in `export const a = 1`. */
  private readonly anchors = new Map<ts.Node, Declaration>();

  constructor(file: ts.SourceFile, nodes: Map<ts.Node, Declaration>, lines: Lines) {
    this.file = file;
    this.nodes = nodes;
    this.lines = lines;
  }

  /** Notes, tags and summaries from the comments above each declaration; task comments wherever they stand. */
  read(): NoteFact[] {
    for (const [node, d] of this.nodes) if (d.name !== "~top") this.remark(d, this.commentsAbove(node, d));
    const loose: NoteFact[] = [];
    if (TASK_TEXT.test(this.file.text)) {
      for (const c of allComments(this.file)) {
        const first = this.lines.of(c.pos);
        this.file.text.slice(c.pos, c.end).split(/\r\n?|\n/).forEach((line, i) => {
          const task = taskOf(line);
          if (!task) return;
          const owner = this.ownerAt(c.pos);
          (owner ? (owner.notes ??= []) : loose).push({ ...task, line: first + i });
        });
      }
    }
    for (const d of this.nodes.values()) d.notes?.sort(byLine);
    return loose.sort(byLine);
  }

  /** The comments that stand directly above a declaration, without a blank line, and those between its decorators and modifiers. */
  private commentsAbove(node: ts.Node, d: Declaration): ts.CommentRange[] {
    const { text } = this.file;
    let anchor = node;
    // `export const a = 1` and `exports.a = 1`: the comment stands above the statement.
    while (anchor.parent && (ts.isVariableDeclaration(anchor) || ts.isVariableDeclarationList(anchor) || ts.isBindingElement(anchor)
      || ts.isObjectBindingPattern(anchor) || ts.isArrayBindingPattern(anchor) || ts.isBinaryExpression(anchor.parent)
      || ts.isExpressionStatement(anchor.parent) && ts.isBinaryExpression(anchor))) anchor = anchor.parent;
    if (anchor !== node && !this.anchors.has(anchor)) this.anchors.set(anchor, d);
    const found = new Map<number, ts.CommentRange>();
    const above = ts.getLeadingCommentRanges(text, anchor.pos) ?? [];
    let next = this.lines.of(anchor.getStart(this.file));
    for (let i = above.length - 1; i >= 0; i--) {
      const c = above[i]!;
      if (this.lines.of(c.end - 1) < next - 1) break;
      found.set(c.pos, c);
      next = this.lines.of(c.pos);
    }
    const inside = [...(node !== anchor ? [node.pos] : []), ...((anchor as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers ?? []).map(m => m.end)];
    for (const at of inside) for (const c of ts.getLeadingCommentRanges(text, at) ?? []) found.set(c.pos, c);
    return [...found.values()].sort((a, b) => a.pos - b.pos);
  }

  private remark(d: Declaration, comments: ts.CommentRange[]): void {
    const keys: readonly string[] = d.what === "type" ? TYPE_TAG_KEYS : MEMBER_TAG_KEYS;
    const add = (note: NoteFact) => (d.notes ??= []).push(note);
    for (const c of comments) {
      const body = this.file.text.slice(c.pos, c.end);
      const isDoc = /^\/\*\*(?!\/)/.test(body);
      const first = this.lines.of(c.pos);
      const lines = body.split(/\r\n?|\n/);
      lines.forEach((line, i) => {
        const at = first + i;
        for (const [written, value] of aiPairs(line) ?? []) {
          const key = TAG_ALIASES[written] ?? written, text = reason(value);
          if ((NOTE_KINDS as readonly string[]).includes(key)) add({ kind: key as NoteKind, ...(text ? { text } : {}), form: "comment", line: at });
          else if (keys.includes(key)) (d.tags ??= {})[key] = text;
        }
        if (isDoc) {
          const deprecated = /(?:^|[\s*])@deprecated\b[ \t]*(.*?)[ \t]*(?:\*\/)?[ \t]*$/.exec(line);
          if (deprecated) {
            const text = reason([deprecated[1]!, ...continued(lines, i + 1)].join(" "));
            add({ kind: "obsolete", ...(text ? { text } : {}), form: "attribute", via: "@deprecated", line: at });
          }
          if (/(?:^|[\s*])@public\b/.test(line)) add({ kind: "keep", form: "attribute", via: "@public", line: at });
        }
        const disabled = /eslint-disable-next-line[ \t]+(.+?)(?:[ \t]+--[ \t]*(.*?))?[ \t]*(?:\*\/)?[ \t]*$/.exec(line);
        for (const rule of disabled?.[1]!.split(/[\s,]+/) ?? []) {
          if (UNUSED_RULES.has(rule)) add({ kind: "keep", ...(reason(disabled![2] ?? "") ? { text: reason(disabled![2]!) } : {}), form: "suppression", via: rule, line: at });
        }
      });
      // The comment nearest to the declaration describes it.
      const summary = isDoc && hasSummary(d) ? summaryOf(body) : undefined;
      if (summary) d.summary = summary;
    }
  }

  /** The innermost declaration whose code holds a position; nothing for the module itself. */
  private ownerAt(position: number): Declaration | undefined {
    let found: Declaration | undefined;
    const visit = (node: ts.Node): void => {
      const d = this.nodes.get(node) ?? this.anchors.get(node);
      if (d && d.name !== "~top") found = d;
      ts.forEachChild(node, child => { if (child.pos <= position && position < child.end) visit(child); });
    };
    visit(this.file);
    return found;
  }
}

/** Rules whose suppression says that code is kept although nothing uses it. */
const UNUSED_RULES = new Set(["no-unused-vars", "@typescript-eslint/no-unused-vars"]);

const TASK_TEXT = new RegExp(`\\b(${TASK_KEYWORDS.join("|")})\\b`);

/** `TODO` in capitals at the start of a line of a comment, after the signs that make it one. */
const TASK = new RegExp(`^[ \\t]*(?://+|/\\*+|\\*+)?[ \\t]*(${TASK_KEYWORDS.join("|")})\\b(?:\\([^)]*\\))?[:\\s-]*(.*?)[ \\t]*(?:\\*/)?[ \\t]*$`);

/** What the first comments of a file say when a tool wrote it. */
const GENERATED = /(?:^|[^\w@])@generated\b|\bauto-?generated\b|\bdo not edit\b/i;

const REASON_LENGTH = 300;

/** The lines of a JSDoc tag's text after its first: up to a blank line, the next tag or the end of the comment. */
function continued(lines: readonly string[], from: number): string[] {
  const text: string[] = [];
  for (const line of lines.slice(from)) {
    const bare = line.replace(/^[ \t]*\*?(?!\/)[ \t]*/, "").replace(/[ \t]*\*\/[ \t]*$/, "");
    if (bare === "" || bare.startsWith("@") || /^[ \t]*\*\//.test(line)) break;
    text.push(bare);
  }
  return text;
}

function reason(text: string): string {
  return shortened(clean(text), REASON_LENGTH);
}

function taskOf(line: string): Omit<NoteFact, "line"> | undefined {
  const found = TASK.exec(line);
  if (!found) return undefined;
  const text = reason(found[2]!);
  return { kind: "task", ...(text ? { text } : {}), form: "comment", via: found[1]! };
}

function byLine(a: NoteFact, b: NoteFact): number {
  return a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);
}

/** Every comment of a file, also those beside code and before a closing bracket. */
function allComments(file: ts.SourceFile): ts.CommentRange[] {
  const found = new Map<number, ts.CommentRange>();
  const visit = (node: ts.Node): void => {
    for (const c of [...ts.getLeadingCommentRanges(file.text, node.pos) ?? [], ...ts.getTrailingCommentRanges(file.text, node.end) ?? []]) found.set(c.pos, c);
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  return [...found.values()].sort((a, b) => a.pos - b.pos);
}

/** Whether the comments before the first code say that a tool wrote the file. */
export function isGeneratedText(text: string): boolean {
  const start = text.startsWith("#!") ? text.indexOf("\n") + 1 : 0;
  return (ts.getLeadingCommentRanges(text, Math.max(0, start)) ?? []).some(c => GENERATED.test(text.slice(c.pos, c.end)));
}

/** Not on what has no documentation of its own in an editor. */
function hasSummary(d: Declaration): boolean {
  return d.nativeKind !== "enum member" && d.kind !== "indexer" && !d.name.startsWith("~");
}

/** The first sentence of a JSDoc comment as plain text: no tags, links as their text. */
function summaryOf(doc: string): string | undefined {
  const words: string[] = [];
  for (const line of doc.replace(/^\/\*\*/, "").replace(/\*\/$/, "").split(/\r\n?|\n/)) {
    const text = line.replace(/^\s*\*?\s?/, "").trim();
    if (text.startsWith("@")) break;
    if (text === "") {
      if (words.length > 0) break;
      continue;
    }
    words.push(text);
  }
  const text = clean(words.join(" ").replace(/\{@link(?:code|plain)?\s+([^}|\s]+)(?:\s*\|\s*|\s+)?([^}]*)\}/g, (_, target: string, label: string) => label.trim() || target));
  const sentence = /^.+?[.!?](?=\s+[A-Z("'`\[]|$)/.exec(text)?.[0] ?? text;
  return sentence === "" ? undefined : shortened(sentence, REASON_LENGTH);
}
