import { expandBraces, Glob, LONGEST_PATTERN } from "./glob.ts";

/** What a package.json says that matters here. */
export interface Manifest {
  text: string;
  name: string | undefined;
  workspaces: string[] | undefined;
  /** Only tells Node.js how to load the files beside it (`{"type":"module"}`): no package of its own. */
  isMarker: boolean;
  /** One of its scripts starts or builds a Next.js app. */
  runsNext: boolean;
  /** One of its lists of dependencies names `@angular/core`: its components may have templates in files of their own. */
  namesAngular: boolean;
}

const DEPENDENCIES = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

const NEXT = /(^|[\s&|;])next(\s+(dev|build|start)\b|\s*$)/;

/** The longest npm allows. */
const LONGEST_NAME = 214;

/** Throws an Error that says what is wrong. */
export function parseManifest(raw: string): Manifest {
  const text = raw.replace(/^\uFEFF/, "");
  const json: unknown = JSON.parse(text);
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw new Error("it does not hold an object");
  const { name, workspaces, scripts } = json as Record<string, unknown>;
  const written = typeof name === "string" && name.trim() !== "" && name.length <= LONGEST_NAME ? name.trim() : undefined;
  const list = Array.isArray(workspaces) ? workspaces : (workspaces as { packages?: unknown } | null | undefined)?.packages;
  return {
    text,
    name: written,
    workspaces: Array.isArray(list) ? list.filter(p => typeof p === "string") : undefined,
    isMarker: written === undefined && !("workspaces" in json || "dependencies" in json || "devDependencies" in json || "scripts" in json),
    runsNext: typeof scripts === "object" && scripts !== null && Object.values(scripts).some(s => typeof s === "string" && NEXT.test(s)),
    namesAngular: DEPENDENCIES.some(key => {
      const list = (json as Record<string, unknown>)[key];
      return typeof list === "object" && list !== null && Object.hasOwn(list, "@angular/core");
    }),
  };
}

/** The packages a folder declares as members of its workspace. */
export class Workspace {
  private readonly folder: string;
  private readonly members: Glob[];
  private readonly except: Glob[];

  constructor(folder: string, patterns: string[]) {
    this.folder = folder;
    const globs = (list: string[]) => list.filter(p => p.length <= LONGEST_PATTERN).flatMap(expandBraces).map(p => new Glob(p.replace(/^(\.?\/)+/, "").replace(/\/+$/, ""), false));
    this.members = globs(patterns.filter(p => !p.startsWith("!")));
    this.except = globs(patterns.filter(p => p.startsWith("!")).map(p => p.slice(1)));
  }

  has(folder: string): boolean {
    if (this.folder !== "" && !folder.startsWith(`${this.folder}/`)) return false;
    const path = this.folder === "" ? folder : folder.slice(this.folder.length + 1);
    return this.members.some(g => g.matches(path)) && !this.except.some(g => g.matches(path));
  }
}

/**
 * The list `packages` of a pnpm-workspace.yaml, or undefined when there is none: such a file then only holds settings.
 * Reads the two ways such a list is written, not YAML as a whole.
 */
export function pnpmPackages(text: string): string[] | undefined {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex(l => /^(packages|"packages"|'packages')\s*:/.test(l));
  if (start < 0) return undefined;
  const first = withoutComment(lines[start]!.slice(lines[start]!.indexOf(":") + 1));
  if (first.startsWith("[")) {
    const list = [first, ...lines.slice(start + 1).map(withoutComment)].join(" ");
    return [...list.slice(1, list.indexOf("]") < 0 ? undefined : list.indexOf("]")).matchAll(/"([^"]*)"|'([^']*)'|([^\s,]+)/g)].map(m => m[1] ?? m[2] ?? m[3]!);
  }
  const packages: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const text = withoutComment(line);
    if (text === "") continue;
    const item = /^-\s+(?:"([^"]*)"|'([^']*)'|(.+))$/.exec(text);
    if (!item) break;
    packages.push(item[1] ?? item[2] ?? item[3]!.trim());
  }
  return packages;
}

function withoutComment(line: string): string {
  return line.replace(/(^|\s)#.*$/, "").trim();
}
