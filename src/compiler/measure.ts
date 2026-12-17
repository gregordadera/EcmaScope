import ts from "typescript";

/** How long code is and how many ways it can take: lines as editors count them, lines with code, decisions. */

const K = ts.SyntaxKind;

/**
 * Lines as editors count them. The compiler also ends a line at U+2028 and U+2029, which editors show inside the line:
 * after one of them, its numbers would point beside the code.
 */
export class Lines {
  readonly starts: number[] = [0];

  constructor(text: string) {
    for (const m of text.matchAll(/\r\n?|\n/g)) this.starts.push(m.index + m[0].length);
  }

  /** The number of the line that holds a position, from 1. */
  of(position: number): number {
    let low = 0, high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle]! <= position) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  }
}

/**
 * How many lines up to each line hold code. A line counts when a piece of syntax starts or ends on it, or when it is a
 * line of text inside one (a template, text in JSX). Blank lines and comments do not.
 */
export function countCodeLines(file: ts.SourceFile, lines: Lines): Uint32Array {
  const { starts } = lines;
  const holds = new Uint8Array(starts.length + 1);
  const visit = (node: ts.Node): void => {
    let leaf = true;
    ts.forEachChild(node, child => { leaf = false; visit(child); });
    if (node.end <= node.pos) return;
    const first = lines.of(node.getStart(file)), last = lines.of(node.end - 1);
    if (!leaf || first === last && !ts.isJsxText(node)) holds[first] = holds[last] = 1;
    else for (let line = first; line <= last; line++) {
      const from = Math.max(node.pos, starts[line - 1]!), to = Math.min(node.end, starts[line] ?? file.text.length);
      if (file.text.slice(from, to).trim() !== "") holds[line] = 1;
    }
  };
  ts.forEachChild(file, visit);
  const sums = new Uint32Array(holds.length);
  for (let line = 1; line < holds.length; line++) sums[line] = sums[line - 1]! + holds[line]!;
  return sums;
}

/** Decisions in a piece of code; its cyclomatic complexity is one more. */
export function branches(node: ts.Node): number {
  let count = 0;
  const visit = (n: ts.Node): void => {
    switch (n.kind) {
      case K.IfStatement: case K.ForStatement: case K.ForInStatement: case K.ForOfStatement: case K.WhileStatement:
      case K.DoStatement: case K.CaseClause: case K.CatchClause: case K.ConditionalExpression:
        count++;
        break;
      case K.BinaryExpression:
        if (LOGICAL.has((n as ts.BinaryExpression).operatorToken.kind)) count++;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return count;
}

const LOGICAL = new Set<ts.SyntaxKind>([
  K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken,
  K.AmpersandAmpersandEqualsToken, K.BarBarEqualsToken, K.QuestionQuestionEqualsToken,
]);
