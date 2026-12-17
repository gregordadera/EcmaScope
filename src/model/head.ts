import { closeSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

/**
 * The head of a model file: its schema and the simple values of its source. Read in pieces, and never the whole file: a
 * model can be larger than memory allows, and what is asked here stands at its start.
 */
export interface Head {
  schema: string;
  /** Strings, numbers, true or false, and lists of strings; whatever else `source` holds is left out. */
  source: Record<string, string | number | boolean | string[]>;
}

const PIECE = 4096;
/** Beyond this, a file says nothing more about itself here. */
const MOST = 65_536;

/** The head of `file`; undefined when it is no JSON object with a schema near its start, or cannot be read. */
export function readHead(file: string): Head | undefined {
  let handle: number;
  try {
    handle = openSync(file, "r");
  } catch {
    return undefined;
  }
  try {
    const piece = Buffer.alloc(PIECE), decoder = new StringDecoder("utf8");
    let text = "";
    for (;;) {
      const length = readSync(handle, piece, 0, PIECE, null);
      const isEnd = length === 0;
      text += isEnd ? decoder.end() : decoder.write(piece.subarray(0, length));
      const found = scan(text);
      if (found === "broken") return undefined;
      if (found !== "more") return headOf(found);
      if (isEnd || text.length >= MOST) {
        const last = scan(text, true);
        return typeof last === "string" ? undefined : headOf(last);
      }
    }
  } finally {
    closeSync(handle);
  }
}

/** Whether `file` is a model of the open format: the only kind of file that export may replace. */
export function isModel(file: string): boolean {
  return readHead(file)?.schema.startsWith("codecivitas.model/") ?? false;
}

interface Found {
  schema?: unknown;
  source?: unknown;
}

function headOf(found: Found): Head | undefined {
  if (typeof found.schema !== "string") return undefined;
  const source: Head["source"] = {};
  if (typeof found.source === "object" && found.source !== null && !Array.isArray(found.source)) {
    for (const [key, value] of Object.entries(found.source)) {
      if (["string", "number", "boolean"].includes(typeof value)) source[key] = value as string | number | boolean;
      else if (Array.isArray(value) && value.every(v => typeof v === "string")) source[key] = value as string[];
    }
  }
  return { schema: found.schema, source };
}

/**
 * Goes through the members of the object at the start of `text` until it has `schema` and `source`. "more": the text
 * ends before them; with `isLast`, what was found so far. "broken": the text is no JSON object.
 */
function scan(text: string, isLast = false): Found | "more" | "broken" {
  const found: Found = {};
  let at = skipSpace(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (at >= text.length) return isLast ? found : "more";
  if (text[at] !== "{") return "broken";
  at++;
  for (;;) {
    at = skipSpace(text, at);
    if (at >= text.length) return isLast ? found : "more";
    if (text[at] === "}") return found;
    if (text[at] !== "\"") return "broken";
    const keyEnd = endOfString(text, at);
    if (keyEnd < 0) return isLast ? found : "more";
    const key = JSON.parse(text.slice(at, keyEnd)) as string;
    at = skipSpace(text, keyEnd);
    if (at >= text.length) return isLast ? found : "more";
    if (text[at] !== ":") return "broken";
    at = skipSpace(text, at + 1);
    const end = endOfValue(text, at);
    if (end === "broken") return "broken";
    if (end < 0) return isLast ? found : "more";
    if (key === "schema" || key === "source") {
      try {
        found[key] = JSON.parse(text.slice(at, end));
      } catch {
        return "broken";
      }
      if ("schema" in found && "source" in found) return found;
    }
    at = skipSpace(text, end);
    if (at >= text.length) return isLast ? found : "more";
    if (text[at] === ",") at++;
    else if (text[at] === "}") return found;
    else return "broken";
  }
}

function skipSpace(text: string, at: number): number {
  while (at < text.length && " \t\r\n".includes(text[at]!)) at++;
  return at;
}

/** Just past the string that starts at `at`; -1 when the text ends before it does. */
function endOfString(text: string, at: number): number {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "\"") return i + 1;
  }
  return -1;
}

/** Just past the value that starts at `at`; -1 when the text ends before it does. */
function endOfValue(text: string, at: number): number | "broken" {
  if (at >= text.length) return -1;
  if (text[at] === "\"") return endOfString(text, at);
  if (text[at] === "{" || text[at] === "[") {
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      const c = text[i];
      if (c === "\"") {
        const end = endOfString(text, i);
        if (end < 0) return -1;
        i = end - 1;
      } else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") {
        if (--depth === 0) return i + 1;
      }
    }
    return -1;
  }
  const match = /^[-+0-9.eEtruefalsn]+/.exec(text.slice(at, at + 64));
  if (!match) return "broken";
  const end = at + match[0].length;
  // A number may go on in the next piece.
  return end >= text.length ? -1 : end;
}
