import { posix } from "node:path";

/**
 * Finds the source a package is built from. Code imports a package of its own repository by name, and its package.json then
 * points to built files, which are missing in a fresh clone and hold no code of the model in any other.
 */
export class PackageSources {
  private readonly packages: Package[];
  private readonly exists: (path: string) => boolean;

  /** `folder` is absolute, with forward slashes, like every path here. */
  constructor(packages: { folder: string; manifest: string }[], exists: (path: string) => boolean) {
    this.packages = packages.map(p => ({ folder: p.folder, manifest: parse(p.manifest) }))
      .sort((a, b) => b.folder.length - a.folder.length);
    this.exists = exists;
  }

  /** The source for what `from` imports as `name`. Nothing for a relative path and for a package that is not ours. */
  ofName(name: string, from: string): string | undefined {
    if (name.startsWith("#")) {
      const own = this.around(from);
      const targets = own && matching(own.manifest.imports, name);
      return targets && this.first(own, targets);
    }
    const [, packageName, rest] = /^((?:@[^/]+\/)?[^/.@][^/]*)(\/.*)?$/.exec(name) ?? [];
    const found = packageName === undefined ? undefined : this.named(packageName);
    return found && this.ofPackage(found, `.${rest ?? ""}`);
  }

  /** Where a file of one of our packages lies that is looked for among the installed ones of `root`. */
  ofInstalled(path: string, root: string): string | undefined {
    if (!path.startsWith(`${root}/node_modules/`)) return undefined;
    const [, name, rest] = /^((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(path.slice(root.length + "/node_modules/".length)) ?? [];
    const found = name === undefined ? undefined : this.named(name);
    return found && posix.join(found.folder, rest!);
  }

  private named(name: string): Package | undefined {
    const found = this.packages.filter(p => p.manifest.name === name);
    // Two packages of one name: there is no telling which one is meant.
    return found.length === 1 ? found[0] : undefined;
  }

  /** The source of a built file in one of our packages. */
  ofBuilt(file: string): string | undefined {
    const own = this.around(file);
    return own && this.first(own, [file.slice(own.folder.length + 1)]);
  }

  /** The sources of what a package offers to others. */
  entries(folder: string): string[] {
    const own = this.packages.find(p => p.folder === folder);
    if (!own) return [];
    const { exports } = own.manifest;
    const subpaths = isObject(exports) ? Object.keys(exports).filter(k => k.startsWith(".")) : [];
    const found = new Set<string | undefined>();
    for (const s of subpaths.length > 0 ? subpaths : ["."]) if (!s.includes("*")) found.add(this.ofPackage(own, s));
    return [...found].filter(f => f !== undefined);
  }

  private ofPackage(own: Package, subpath: string): string | undefined {
    const { exports, types, typings, module, main } = own.manifest;
    if (exports !== undefined && exports !== null) {
      const targets = matching(isObject(exports) && Object.keys(exports).some(k => k.startsWith(".")) ? exports : { ".": exports }, subpath);
      return targets && this.first(own, subpath === "." ? [...targets, ...USUAL] : targets);
    }
    if (subpath !== ".") return this.first(own, [subpath]);
    return this.first(own, [...[types, typings, module, main].filter(t => typeof t === "string"), "index", ...USUAL]);
  }

  private first(own: Package, targets: string[]): string | undefined {
    for (const target of targets) {
      const parts = target.replace(EXTENSION, "").split("/").filter(p => p !== "" && p !== ".");
      const path = parts.join("/");
      // TypeScript is a source wherever it lies. dist/esm/cart.js comes from src/cart.ts, or from cart.ts. Only then it can be
      // a source itself: in many packages lib/cart.js is.
      const candidates = TYPESCRIPT.map(e => path + e);
      for (let i = 1; i < parts.length && BUILT.has(parts[i - 1]!); i++) {
        const rest = parts.slice(i).join("/");
        candidates.push(...CODE.map(e => `src/${rest}${e}`), ...TYPESCRIPT.map(e => rest + e));
      }
      candidates.push(...CODE.map(e => path + e));
      const found = candidates.map(c => posix.join(own.folder, c)).find(this.exists);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  private around(file: string): Package | undefined {
    return this.packages.find(p => file.startsWith(`${p.folder}/`));
  }
}

interface Package {
  folder: string;
  manifest: Record<string, unknown>;
}

const EXTENSION = /(\.d)?\.([cm]?[jt]s|[jt]sx)$/i;
const TYPESCRIPT = [".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"];
const CODE = [...TYPESCRIPT, ".d.ts", ".js", ".jsx", ".mjs", ".cjs", "/index.d.ts", "/index.js", "/index.jsx", "/index.mjs"];
const BUILT = new Set(["dist", "build", "out", "output", "lib", "es", "esm", "cjs", "umd", "types"]);
/** Where a package starts when its built files have other names than its sources. */
const USUAL = ["src/index", "src/main"];

/** What `exports` or `imports` says about a name: its targets, the source itself first if it is named. */
function matching(map: unknown, name: string): string[] | undefined {
  if (!isObject(map)) return undefined;
  if (name in map) return leaves(map[name]);
  // Of several patterns the one with the longest beginning holds.
  const patterns = Object.keys(map).filter(k => k.includes("*")).sort((a, b) => b.indexOf("*") - a.indexOf("*"));
  for (const pattern of patterns) {
    const start = pattern.slice(0, pattern.indexOf("*")), end = pattern.slice(pattern.indexOf("*") + 1);
    if (name.length < start.length + end.length || !name.startsWith(start) || !name.endsWith(end)) continue;
    const middle = name.slice(start.length, name.length - end.length);
    return leaves(map[pattern]).map(t => t.replaceAll("*", () => middle));
  }
  return undefined;
}

/** All paths a target names under its conditions. */
function leaves(target: unknown): string[] {
  const found: { path: string; rank: number }[] = [];
  const visit = (t: unknown, rank: number): void => {
    if (typeof t === "string") found.push({ path: t, rank });
    else if (Array.isArray(t)) for (const x of t) visit(x, rank);
    else if (isObject(t)) for (const [condition, x] of Object.entries(t)) visit(x, Math.min(rank, RANK[condition] ?? 2));
  };
  visit(target, 2);
  return found.sort((a, b) => a.rank - b.rank).map(f => f.path);
}

const RANK: Record<string, number> = { source: 0, development: 1, types: 1 };

function parse(manifest: string): Record<string, unknown> {
  try {
    const json: unknown = JSON.parse(manifest);
    return isObject(json) ? json : {};
  } catch {
    return {};
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
