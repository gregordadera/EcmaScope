import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { isTemplate } from "../files.ts";
import { MAX_BYTES } from "../limits.ts";
import type { TemplateFacts, TemplateParser } from "./angular.ts";
import { decode } from "./decode.ts";
import type { Disk } from "./disk.ts";
import type { Companion } from "./facts.ts";

/** A template that was not read, and why. */
export interface NotRead {
  reason: string;
}

/** What the reader of a file asks about the templates of its components. */
export interface Templates {
  /** A template written as a string in the file, from the first character after its quote to the quote that ends it. */
  inline(text: string, url: string, start: number, end: number): { facts: TemplateFacts } | NotRead;
  /** The file a component names by `templateUrl`, written in the file `from`; or why it is not read. */
  file(from: string, url: string): { companion: Companion; facts: TemplateFacts } | NotRead;
}

/** Reads templates of the files below `root`, and only those: the model knows no path with `..`. */
export class CompanionReader implements Templates {
  private readonly parser: TemplateParser;
  private readonly disk: Disk;
  private readonly root: string;

  /** `disk` has `root` as its boundary. */
  constructor(parser: TemplateParser, disk: Disk, root: string) {
    this.parser = parser;
    this.disk = disk;
    this.root = root;
  }

  inline(text: string, url: string, start: number, end: number): { facts: TemplateFacts } | NotRead {
    return parsed(() => this.parser.facts({ text, url, inside: { start, end } }));
  }

  file(from: string, url: string): { companion: Companion; facts: TemplateFacts } | NotRead {
    const found = this.read(from, url);
    if ("reason" in found) return found;
    const { path, bytes } = found;
    const text = decode(bytes);
    if (text.includes("\0")) return { reason: "not a text file" };
    const lines = text.split(/\r\n?|\n/);
    const filled = lines.filter(l => l.trim() !== "").length;
    let end = lines.length;
    while (end > 1 && lines[end - 1]!.trim() === "") end--;
    const companion = { path, hash: createHash("sha256").update(bytes).digest("hex"), start: 1, end, loc: filled };
    const read = parsed(() => this.parser.facts({ text, url: path }));
    return "reason" in read ? read : { companion, ...read };
  }

  private read(from: string, url: string): { path: string; bytes: Buffer } | NotRead {
    return templateFile(this.disk, this.root, from, url);
  }
}

/**
 * The bytes of the template file that `url`, written in the file `from`, names; or why it is not read. Paths count from
 * `root`, which is the boundary of `disk`.
 */
export function templateFile(disk: Disk, root: string, from: string, url: string): { path: string; bytes: Buffer } | NotRead {
  if (/^([\\/]|[a-z]:)/i.test(url)) return { reason: "absolute path" };
  if (!isTemplate(url)) return { reason: "not an .html, .htm or .svg file" };
  const path = posix.normalize(posix.join(posix.dirname(from), url.replaceAll("\\", "/")));
  if (path === ".." || path.startsWith("../")) return { reason: "outside the folder" };
  const absolute = join(root, path);
  try {
    lstatSync(absolute);
  } catch {
    return { reason: "not found" };
  }
  // Behind links: a link that leads out of the folder, or to nothing, is not followed.
  const real = disk.real(absolute);
  if (real === undefined) return { reason: "outside the folder" };
  if (statSync(real).size > MAX_BYTES) return { reason: "larger than 2 MB" };
  try {
    return { path, bytes: readFileSync(real) };
  } catch (e) {
    return { reason: (e as NodeJS.ErrnoException).code ?? "could not be read" };
  }
}

/** A template too deep for the parser costs itself, not the file of its component. */
function parsed(parse: () => TemplateFacts): { facts: TemplateFacts } | NotRead {
  try {
    return { facts: parse() };
  } catch (e) {
    return { reason: e instanceof RangeError ? "nested too deeply" : "the parser failed" };
  }
}
