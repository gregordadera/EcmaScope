import { readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { isSource, isTemplate, notReadYet } from "../files.ts";
import { MAX_BYTES, readSetting } from "../limits.ts";
import { ordinal } from "../text.ts";
import { Ignore } from "./ignore.ts";
import { parseManifest, pnpmPackages, Workspace, type Manifest } from "./workspace.ts";

/** A package as the walk finds it. All paths here count from `top`, with forward slashes; the top itself is "". */
export interface FoundPackage {
  folder: string;
  /** Absent for files that belong to no package.json. */
  manifest: Manifest | undefined;
  /** It declares members, so that its package.json stands for all of them. */
  isWorkspace: boolean;
}

export interface FoundFile {
  path: string;
  package: FoundPackage;
  /** The dist, build or coverage folder it lies in: such files are read only where the folder holds TypeScript. */
  output?: string;
}

export interface Found {
  packages: FoundPackage[];
  sources: FoundFile[];
  /** Every tsconfig*.json and jsconfig.json. */
  configs: string[];
  /** Every package.json and pnpm-workspace.yaml. */
  settings: string[];
  /**
   * Files of the entry that can be the template of an Angular component (`.html .htm .svg`), below a package.json that
   * names `@angular/core`: the packages of a workspace often leave that to the one at its top. Which ones are templates,
   * only the compiler tells: the stamp counts all of them.
   */
  templates: string[];
  /** Source files outside the entry: the compiler can read them through an import. */
  elsewhere: string[];
  /** All that were entered. */
  folders: Set<string>;
  /** Folders that hold a Next.js app. */
  nextApps: Set<string>;
  /** Larger than MAX_BYTES. */
  tooLarge: string[];
  /** Links are not followed: they can lead out of the project. */
  links: string[];
  /** Folders with a .git of their own. */
  repositories: string[];
  /** Files of languages that are not read yet, by extension. */
  unsupported: Map<string, number>;
  /** Folders and files with settings that could not be read. */
  unreadable: string[];
}

export interface WalkOptions {
  /** Absolute: the root of the repository, or of what stands for it. */
  top: string;
  /** The folder the user named. It is entered whatever rules leave it out, and only what is in it is reported. */
  entry: string;
  /** The package `entry` lies in. It counts as one even where a workspace does not name it: the user asked for it. */
  entryPackage: string | undefined;
  /** Also look for source files outside `entry`. */
  everywhere: boolean;
  /**
   * For a survey: a file of the entry is not measured, and one larger than MAX_BYTES is among `sources`, not `tooLarge`. A
   * survey lists both alike, and a stat of each file costs more than the rest of the walk.
   */
  unmeasured?: boolean;
}

/** Installed packages, output of builds, caches and the stores of version control. */
const SKIPPED = new Set([
  "node_modules", "bower_components", "jspm_packages",
  ".git", ".hg", ".svn", ".yarn", ".pnpm-store", ".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".turbo", ".cache", ".vercel", ".netlify",
]);

/**
 * Usually what a build or a test run wrote; but some projects keep their build scripts in `build`, or a page in
 * `routes/coverage`. Whose it is, the files tell.
 */
const OUTPUT = new Set(["dist", "build", "coverage"]);

interface Place {
  ignore: Ignore;
  package: FoundPackage;
  workspaces: Workspace[];
  /** The dist, build or coverage folder this one lies in. */
  output?: string;
  /** A package.json here or above names `@angular/core`. */
  angular: boolean;
}

/** Finds the packages of a repository and the source files of the entry. Starts no program, not even Git. */
export function walk({ top, entry, entryPackage, everywhere, unmeasured = false }: WalkOptions): Found {
  const found: Found = { packages: [], sources: [], configs: [], settings: [], templates: [], elsewhere: [], folders: new Set(), nextApps: new Set(), tooLarge: [], links: [], repositories: [], unsupported: new Map(), unreadable: [] };
  const isAbove = (folder: string) => folder === "" || entry === folder || entry.startsWith(`${folder}/`);
  const isInside = (folder: string) => entry === "" || folder === entry || folder.startsWith(`${entry}/`);

  const visit = (folder: string, place: Place): void => {
    const reported = isInside(folder);
    let entries: Dirent[];
    try {
      entries = readdirSync(join(top, folder), { withFileTypes: true }).sort((a, b) => ordinal(a.name, b.name));
    } catch (e) {
      if (folder === entry) throw e;
      if (reported) found.unreadable.push(folder);
      return;
    }
    if (entries.some(e => e.name === ".git") && !isAbove(folder)) {
      if (reported) found.repositories.push(folder);
      return;
    }
    found.folders.add(folder);
    const has = (name: string) => entries.some(e => e.name === name && e.isFile());
    const at = (name: string) => (folder === "" ? name : `${folder}/${name}`);
    const read = <T>(name: string, parse: (text: string) => T): T | undefined => {
      if (!has(name)) return undefined;
      if (name !== ".gitignore") found.settings.push(at(name));
      try {
        return parse(readSetting(join(top, folder, name)));
      } catch {
        if (reported) found.unreadable.push(at(name));
        return undefined;
      }
    };

    const ignore = read(".gitignore", text => place.ignore.with(folder, text)) ?? place.ignore;
    const here: Place = { ...place, ignore };
    const manifest = read("package.json", parseManifest);
    if (manifest?.namesAngular) here.angular = true;
    // A package.json in dist is usually one a build copied there: only a workspace that names the folder makes it a package.
    const isOutput = place.output !== undefined;
    if (!isOutput && (manifest?.runsNext || entries.some(e => e.isFile() && /^next\.config\.([cm]?js|m?ts)$/.test(e.name)))) found.nextApps.add(folder);
    const isMember = place.workspaces.length > 0 ? place.workspaces.some(w => w.has(folder)) : manifest?.isMarker === false && !isOutput;
    const isPackage = folder === "" || manifest !== undefined && (isMember || folder === entryPackage);
    const declared = read("pnpm-workspace.yaml", pnpmPackages) ?? manifest?.workspaces;
    if (isPackage) {
      here.package = { folder, manifest, isWorkspace: declared !== undefined };
      found.packages.push(here.package);
      if (!isMember) here.workspaces = [];
    }
    if (declared && (isPackage || manifest === undefined && !isOutput)) here.workspaces = [...here.workspaces, new Workspace(folder, declared)];

    found.configs.push(...entries.filter(e => e.isFile() && /^(tsconfig.*|jsconfig)\.json$/i.test(e.name)).map(e => at(e.name)));
    for (const e of entries) {
      const path = at(e.name);
      if (e.isDirectory()) {
        if (isAbove(path)) visit(path, here);
        else if (!SKIPPED.has(e.name) && !ignore.ignores(path, true)) visit(path, OUTPUT.has(e.name) && here.output === undefined ? { ...here, output: path } : here);
      } else if (!reported && !everywhere) {
        if (e.isFile() && isSource(e.name) && !SKIPPED.has(e.name) && !ignore.ignores(path, false)) found.elsewhere.push(path);
      } else if (SKIPPED.has(e.name) || ignore.ignores(path, false)) continue;
      else if (e.isSymbolicLink()) {
        if (reported) found.links.push(path);
      } else if (e.isFile()) {
        const other = notReadYet(e.name);
        if (other && reported) found.unsupported.set(other, (found.unsupported.get(other) ?? 0) + 1);
        else if (isTemplate(e.name)) {
          if (here.angular) found.templates.push(path);
        } else if (!isSource(e.name)) continue;
        else if (unmeasured && reported || sizeOf(join(top, path)) <= MAX_BYTES) found.sources.push({ path, package: here.package, ...(here.output ? { output: here.output } : {}) });
        else if (reported) found.tooLarge.push(path);
      }
    }
  };
  visit("", { ignore: Ignore.none, package: undefined!, workspaces: [], angular: false });
  return found;
}

/** A file that is gone by now counts as empty; reading it reports the rest. */
function sizeOf(file: string): number {
  return statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}
