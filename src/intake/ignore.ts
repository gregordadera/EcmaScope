import { Glob, LONGEST_PATTERN } from "./glob.ts";

interface Rule {
  glob: Glob;
  folderOnly: boolean;
  /** `!pattern`: takes back what an earlier rule left out. */
  keeps: boolean;
}

/**
 * The rules of the .gitignore files from the root of the repository down to a folder. What they leave out was not
 * written by hand. Only these files count: Git's own lists (.git/info/exclude, the user's global one) differ per machine.
 */
export class Ignore {
  static readonly none = new Ignore("", [], undefined);

  /** How many names the folder of the .gitignore has. */
  private readonly depth: number;
  private readonly rules: Rule[];
  private readonly above: Ignore | undefined;

  private constructor(folder: string, rules: Rule[], above: Ignore | undefined) {
    this.depth = folder === "" ? 0 : folder.split("/").length;
    this.rules = rules;
    this.above = above;
  }

  /** These rules and those of the .gitignore in `folder`. */
  with(folder: string, text: string): Ignore {
    return new Ignore(folder, text.split(/\r?\n/).flatMap(parseRule), this);
  }

  /** The last rule that fits decides, and the file nearest to the path comes last. The folders above are the caller's. */
  ignores(path: string, isFolder: boolean): boolean {
    return this.ignoresNames(path.split("/"), isFolder);
  }

  /** The path is split once for all files up to the root; each counts from its own folder. */
  private ignoresNames(names: string[], isFolder: boolean): boolean {
    const inside = this.depth === 0 ? names : names.slice(this.depth);
    for (let i = this.rules.length - 1; i >= 0; i--) {
      const rule = this.rules[i]!;
      if ((isFolder || !rule.folderOnly) && rule.glob.matchesNames(inside)) return !rule.keeps;
    }
    return this.above?.ignoresNames(names, isFolder) ?? false;
  }
}

function parseRule(line: string): Rule[] {
  if (line.length > LONGEST_PATTERN) return [];
  // Blanks at the end do not count unless the last one is escaped.
  let pattern = line.replace(/(?<!\\)[ \t]+$/, "");
  if (pattern === "" || pattern.startsWith("#")) return [];
  const keeps = pattern.startsWith("!");
  if (keeps) pattern = pattern.slice(1);
  const folderOnly = pattern.endsWith("/");
  if (folderOnly) pattern = pattern.slice(0, -1);
  if (pattern === "" || pattern === "/") return [];
  // Without a slash inside, the name counts at any depth.
  if (!pattern.includes("/")) pattern = `**/${pattern}`;
  else if (pattern.startsWith("/")) pattern = pattern.slice(1);
  // `a/**` is what is in a, not a itself.
  if (pattern.endsWith("/**")) pattern += "/*";
  return [{ glob: new Glob(pattern, true), folderOnly, keeps }];
}
