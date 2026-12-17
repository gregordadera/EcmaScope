import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import type { Missing, Package, Project, Survey } from "../analysis.ts";
import type { ConfigFacts, ConfigRequest } from "../compiler/facts.ts";
import { isTypeScriptSource } from "../files.ts";
import { ordinal } from "../text.ts";
import { readSetting } from "../limits.ts";
import { NextApps } from "./next.ts";
import { folderOf, foldersAbove, Programs } from "./programs.ts";
import { walk, type Found, type FoundPackage } from "./walk.ts";
import { parseManifest, pnpmPackages, Workspace, type Manifest } from "./workspace.ts";

/** What the user named, and the repository around it. */
export interface Entry {
  /** Absolute, with links resolved: the folder of the entry. */
  root: string;
  /** The file, when it is one. */
  file: string | undefined;
  /** Absolute: the root of the repository, or of what stands for it. */
  top: string;
  /** The folder of the package the entry lies in. */
  nearest: string | undefined;
}

/** Reads tsconfig files as data, never as code: in EcmaScope the compiler process does. */
export type ReadConfigs = (request: Omit<ConfigRequest, "type">) => Promise<ConfigFacts>;

const TEST = /\.(test|spec|stories)\.[a-z]+$|(^|\/)(tests?|e2e|__tests__)\//i;

/** A problem with what the user gave us, to be shown as it is. */
export class EntryError extends Error {}

export function findEntry(path: string): Entry {
  const given = resolve(path);
  const stats = statSync(given, { throwIfNoEntry: false });
  if (!stats) throw new EntryError(`There is nothing at ${given}.`);
  const file = stats.isDirectory() ? undefined : basename(given);
  if (file !== undefined && !isConfig(file) && file.toLowerCase() !== "package.json") {
    throw new EntryError(`${given} is neither a folder nor a package.json or tsconfig.json.`);
  }
  const root = realpathSync.native(file === undefined ? given : dirname(given));
  return { root, file, ...surroundings(root) };
}

const isConfig = (file: string): boolean => /^tsconfig.*\.json$/i.test(file);

/**
 * Opens what the user named:
 * - a folder: everything in it;
 * - a package.json: its package, or all packages of the workspace it declares;
 * - a tsconfig.json: the files it covers, with those of its references.
 * Whatever is named, a file belongs to the same package and gets the same IDs.
 */
export async function openProject(entry: Entry, readConfigs: ReadConfigs, maxFiles: number): Promise<Project> {
  const { root, file, top } = entry;
  const entryFolder = from(top, root);
  const found = walkOf(entry);
  const toRoot = (path: string) => posix.relative(`/${entryFolder}`, `/${path}`) || ".";
  const packages = describe(found.packages, toRoot);
  const own = found.packages.find(p => p.folder === entryFolder);

  let { sources } = found;
  const missing: Missing = {
    packages: [], outside: [], configs: [], outputs: [], empty: [], beyond: 0, unsupported: found.unsupported, tooLarge: found.tooLarge.map(toRoot), links: found.links.map(toRoot),
    repositories: found.repositories.map(toRoot), unreadable: found.unreadable.map(toRoot),
  };
  const named = file !== undefined && isConfig(file) ? posix.join(entryFolder, file) : undefined;
  if (named === undefined && file !== undefined && own !== undefined && !own.isWorkspace) {
    const others = found.packages.filter(p => p !== own && (entryFolder === "" || p.folder.startsWith(`${entryFolder}/`)));
    missing.packages = others.map(p => toRoot(p.folder));
    sources = sources.filter(s => s.package === own);
  }
  // With a tsconfig as entry, only it can tell which files are meant.
  const folders = new Set(named === undefined ? sources.flatMap(s => foldersAbove(s.path)) : foldersAbove(named));
  const { configs, problems } = await readConfigs({
    boundary: top, configs: [...new Set([...(named === undefined ? [] : [named]), ...found.configs.filter(c => folders.has(folderOf(c)))])],
    packages: found.packages.filter(p => p.manifest).map(p => ({ folder: p.folder, manifest: p.manifest!.text })),
  });
  const programs = new Programs(configs, named);
  const fatal = problems.find(p => p.fatal && programs.isNamed(p.path));
  if (fatal) throw new EntryError(`${join(top, fatal.path)}:${fatal.line}: ${fatal.message}`);
  missing.configs = problems.map(p => `${toRoot(p.path)}:${p.line} (${p.message})`);
  // A dist, build or coverage folder with TypeScript in it was written by hand; JavaScript and declarations can be a build's. Said,
  // unless a tsconfig names it as its output, or was named itself and tells which files are meant.
  const written = new Set(configs.flatMap(c => c.outputs));
  for (const [folder, inside] of Map.groupBy(sources.filter(s => s.output !== undefined), s => s.output!)) {
    if (inside.some(s => isTypeScriptSource(s.path))) continue;
    const left = new Set(inside);
    sources = sources.filter(s => !left.has(s));
    if (named === undefined && !written.has(folder)) missing.outputs.push({ folder: toRoot(folder), files: inside.length });
  }
  if (named !== undefined) {
    const covered = programs.namedInputs;
    sources = sources.filter(s => covered.has(s.path));
    // Paths count from the folder of the entry, and a reader of the model takes none that leads out of it.
    const isInside = (path: string) => entryFolder === "" || path.startsWith(`${entryFolder}/`);
    missing.outside = sources.filter(s => !isInside(s.path)).map(s => toRoot(s.path));
    sources = sources.filter(s => isInside(s.path));
  } else {
    const withPackage = new Set(sources.map(s => s.package.folder));
    // What the compiler wrote has no TypeScript in it but declarations. Anything else there was put there by hand.
    for (const folder of new Set(configs.filter(c => withPackage.has(folderOf(c.path))).flatMap(c => c.outputs))) {
      const isIn = (path: string) => path.startsWith(`${folder}/`);
      if (!sources.some(s => isIn(s.path) && isTypeScriptSource(s.path))) sources = sources.filter(s => !isIn(s.path));
    }
  }
  // A package that holds nothing to read is said: perhaps its sources are of a language not read yet, or left out.
  if (named === undefined && sources.length > 0) {
    const holding = new Set(sources.map(s => s.package)), left = new Set(missing.packages);
    const isInside = (folder: string) => entryFolder === "" || folder === entryFolder || folder.startsWith(`${entryFolder}/`);
    missing.empty = found.packages.filter(p => p.manifest && !p.isWorkspace && isInside(p.folder) && !holding.has(p) && !left.has(toRoot(p.folder))).map(p => toRoot(p.folder));
  }
  missing.beyond = Math.max(0, sources.length - maxFiles);
  sources = sources.slice(0, maxFiles);
  const apps = new NextApps(found.nextApps, found.folders);
  const packageOf = new Map(sources.map(s => [s.path, s.package.folder]));
  return {
    root,
    top,
    files: sources.map(s => {
      const pathInPackage = s.package.folder === "" ? s.path : s.path.slice(s.package.folder.length + 1);
      const isTest = TEST.test(pathInPackage) || programs.isTest(s.path);
      return { path: toRoot(s.path), pathInPackage, package: packages.get(s.package)!, isTest, role: isTest ? undefined : apps.role(s.path) };
    }),
    programs: programs.assign(sources.map(s => s.path), f => packageOf.get(f)!).map(p => ({
      config: p.config === undefined ? undefined : toRoot(p.config), files: p.files.map(toRoot), context: p.context.map(toRoot),
    })),
    packages: found.packages.filter(p => p.manifest).map(p => ({ folder: toRoot(p.folder), manifest: p.manifest!.text })),
    missing,
    inputs: {
      // A folder and its package.json that cover the same files are the same entry: they give the same model.
      entry: file !== undefined && isConfig(file) ? `tsconfig ${posix.join(entryFolder, file)}` : `folder ${entryFolder || "."}`,
      walked: surveyOf(found),
      configs: [...new Set(configs.flatMap(c => c.read))].sort(ordinal),
    },
  };
}

const from = (folder: string, path: string) => relative(folder, path).replaceAll("\\", "/");

function walkOf({ root, file, top, nearest }: Entry, unmeasured = false): Found {
  return walk({
    top, entry: from(top, root), everywhere: file !== undefined && isConfig(file),
    entryPackage: nearest === undefined ? undefined : from(top, nearest), unmeasured,
  });
}

/** What a walk finds for the stamp of the inputs, without the compiler: to tell whether anything may have changed. */
export function survey(entry: Entry): Survey {
  return surveyOf(walkOf(entry, true));
}

function surveyOf(found: Found): Survey {
  const sorted = (paths: string[]) => [...new Set(paths)].sort(ordinal);
  return {
    sources: sorted([...found.sources.map(s => s.path), ...found.tooLarge, ...found.elsewhere]),
    settings: sorted([...found.settings, ...found.configs]),
    packages: sorted(found.packages.map(p => p.folder)),
    templates: sorted(found.templates),
  };
}

/** Names of packages must not depend on the entry: they are found for the whole repository. */
function describe(found: FoundPackage[], toRoot: (path: string) => string): Map<FoundPackage, Package> {
  const times = new Map<string, number>();
  for (const { manifest } of found) if (manifest?.name) times.set(manifest.name, (times.get(manifest.name) ?? 0) + 1);
  return new Map(found.map(p => {
    const folder = p.folder === "" ? "." : `./${p.folder}`;
    const name = p.manifest?.name;
    const group = posix.dirname(toRoot(p.folder));
    const path = p.manifest ? toRoot(posix.join(p.folder, "package.json")) : toRoot(p.folder);
    return [p, {
      name: name === undefined ? folder : times.get(name)! > 1 ? `${name}@${folder}` : name,
      // A package around the entry: the entry stands for what of it is read, and no path of the model leads out of it.
      path: path === ".." || path.startsWith("../") ? "." : path,
      group: group === "." || group === ".." || group.startsWith("../") ? null : group,
      manifest: p.manifest?.text ?? "",
    }];
  }));
}

/**
 * The folder names are counted from, and the package the entry lies in. That folder is the root of the repository;
 * without one, the workspace that names the package; without that, the package or the entry itself.
 */
function surroundings(root: string): { top: string; nearest: string | undefined } {
  let nearest: string | undefined, workspace: string | undefined;
  for (let folder = root; ; folder = dirname(folder)) {
    const manifest = manifestIn(folder, folder === root);
    if (nearest === undefined && manifest && !manifest.isMarker) nearest = folder;
    if (workspace === undefined && declares(folder, manifest, nearest ?? root)) workspace = folder;
    if (existsSync(join(folder, ".git"))) return { top: folder, nearest };
    if (dirname(folder) === folder) return { top: workspace ?? nearest ?? root, nearest };
  }
}

/** The package.json of a folder. A broken one only matters where the user pointed to it. */
function manifestIn(folder: string, isEntry: boolean): Manifest | undefined {
  const file = join(folder, "package.json");
  if (!existsSync(file)) return undefined;
  try {
    return parseManifest(readSetting(file));
  } catch (e) {
    if (isEntry) throw new EntryError(`${file} cannot be read: ${(e as Error).message}`);
    return undefined;
  }
}

/** Whether a folder declares a workspace that `member` is part of. */
function declares(folder: string, manifest: Manifest | undefined, member: string): boolean {
  let patterns: string[] | undefined;
  try {
    patterns = pnpmPackages(readSetting(join(folder, "pnpm-workspace.yaml")));
  } catch {
    // Most have none.
  }
  patterns ??= manifest?.workspaces;
  return patterns !== undefined && (member === folder || new Workspace("", patterns).has(relative(folder, member).replaceAll("\\", "/")));
}
