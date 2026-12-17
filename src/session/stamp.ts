import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { lstat, stat } from "node:fs/promises";
import { join, posix, relative } from "node:path";
import type { Analysis, Project, Survey } from "../analysis.ts";
import { companionsOf } from "../compiler/facts.ts";
import { survey, type Entry } from "../intake/project.ts";
import { MAX_BYTES } from "../limits.ts";
import { MAPPING_VERSION } from "../model/build.ts";
import { ordinal } from "../text.ts";
import { VERSION } from "../version.ts";
import { compilerVersion } from "./info.ts";

/**
 * The stamp of what an analysis read (`source.buildInputs`), and what tells cheaply whether it may have changed.
 *
 * The stamp is a hash over contents only: the versions, how the entry was named, every source file of the repository,
 * every file that can be the template of an Angular component (of one larger than 2 MB, which the compiler does not read,
 * only that it is there), every package.json, pnpm-workspace.yaml and tsconfig with
 * what they extend, and what is installed. Never a time, never a
 * path of this machine: the same project gives the same stamp anywhere. What is installed is told by the mark a package
 * manager leaves in node_modules (konzept/a1m/marken.md); where node_modules has no mark that is known, there is no stamp.
 * The members of a pnpm or npm workspace are installed from its top: the mark there names them, and stands for theirs.
 *
 * The snapshot holds time and size of every such file. While they are the same, and the walk finds the same files,
 * nothing was changed, and no file has to be read.
 */

/** What npm and pnpm leave in node_modules, and that changes with what they install. */
const MARKS = [".package-lock.json", ".pnpm/lock.yaml"];
const LOCKS = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

/** What stands for the content of a template the compiler does not read (src/compiler/companions.ts): only its size counts. */
const TOO_LARGE = "larger than 2 MB";

/** Files looked at side by side: one after the other, a stat waits for the disk each time (typescript: 1.8 s against 0.5 s). */
const SIDE_BY_SIDE = 16;

export interface Snapshot {
  walked: Survey;
  /** Path from the top: time and size, `dir` for a folder, `-` for nothing there. */
  stats: Map<string, string>;
}

/** What is taken before the compiler reads, so that a change during the analysis is seen afterwards. */
export interface Taken {
  top: string;
  snapshot: Snapshot;
  /** Hashes of files whose content the compiler does not tell, taken with the snapshot. */
  hashes: Map<string, string>;
  /** node_modules, marks and lock files of every package folder. */
  installs: string[];
  /** Whether a node_modules has no mark that is known. */
  isUnmarked: boolean;
}

/** Takes time, size and, where the compiler will not tell it, the content of every input. `project` is just opened. */
export function take(project: Project): Taken {
  const { top, inputs } = project;
  const stats = new Map<string, string>(), hashes = new Map<string, string>();
  const own = new Set(project.files.map(f => fromTop(project, f.path)));
  const installs: string[] = [], unmarked: string[] = [];
  const note = (path: string, hash: boolean, limit = Infinity) => {
    const stats_ = statOf(join(top, path));
    stats.set(path, stats_);
    if (hash && stats_ !== "-" && stats_ !== "dir") hashes.set(path, sizeOf(stats_) > limit ? TOO_LARGE : hashOf(join(top, path)));
  };
  for (const path of inputs.walked.sources) note(path, !own.has(path));
  // Which of them the compiler reads, only it tells; those it reads get the hash it saw.
  for (const path of inputs.walked.templates) note(path, true, MAX_BYTES);
  for (const path of settingsOf(project)) note(path, true);
  for (const folder of inputs.walked.packages) {
    const at = (name: string) => posix.join(folder, name);
    const marks = MARKS.map(m => at(`node_modules/${m}`)), locks = LOCKS.map(at);
    for (const path of [at("node_modules"), ...marks, ...locks]) note(path, path !== at("node_modules"));
    if (stats.get(at("node_modules")) === "dir" && marks.every(m => !hashes.has(m))) unmarked.push(folder);
    installs.push(at("node_modules"), ...marks, ...locks);
  }
  const isUnmarked = unmarked.some(folder => !isInstalledFromAbove(top, folder, inputs.walked.packages, hashes));
  return { top, snapshot: { walked: inputs.walked, stats }, hashes, installs, isUnmarked };
}

/**
 * Whether the mark of a package folder above `folder` names it: pnpm keeps the lock file as installed, whose `importers`
 * list every member it installed; npm lists each member under `packages`. Such a member's node_modules holds links into
 * the store at the top, and changes only with that mark.
 */
function isInstalledFromAbove(top: string, folder: string, packages: string[], hashes: Map<string, string>): boolean {
  for (const above of packages) {
    if (above === folder || (above !== "" && !folder.startsWith(`${above}/`))) continue;
    const name = above === "" ? folder : folder.slice(above.length + 1);
    const pnpm = posix.join(above, "node_modules", MARKS[1]!), npm = posix.join(above, "node_modules", MARKS[0]!);
    try {
      if (hashes.has(pnpm) && importersOf(readFileSync(join(top, pnpm), "utf8")).has(name)) return true;
      if (hashes.has(npm) && (JSON.parse(readFileSync(join(top, npm), "utf8")) as { packages?: Record<string, unknown> }).packages?.[name] !== undefined) return true;
    } catch {
      // A mark that cannot be read or taken apart names nothing.
    }
  }
  return false;
}

/** The keys under `importers:` of a pnpm lock file: the folders of the workspace it installed, from its top. */
function importersOf(lock: string): Set<string> {
  const found = new Set<string>();
  let inside = false;
  for (const line of lock.split(/\r?\n/)) {
    if (/^\S/.test(line)) inside = line.startsWith("importers:");
    else if (inside) {
      const key = /^ {2}(['"]?)(\S.*?)\1:\s*$/.exec(line);
      if (key) found.add(key[2]!);
    }
  }
  return found;
}

/**
 * Adds time, size and content of files the compiler loaded beside the inputs (declaration files, JSON modules), counted from
 * the root, so that the snapshot tells when they change too. They do not count in the stamp.
 */
export function cover(taken: Taken, project: Project, files: Iterable<string>): void {
  for (const file of files) {
    const path = fromTop(project, file);
    if (taken.snapshot.stats.has(path)) continue;
    const stats = statOf(join(taken.top, path));
    taken.snapshot.stats.set(path, stats);
    if (stats !== "-" && stats !== "dir") taken.hashes.set(path, hashOf(join(taken.top, path)));
  }
}

/**
 * The stamp, from what was taken and what the compiler read; undefined without one. Files the compiler read are counted
 * with the hash it saw: the stamp belongs to what was analysed.
 */
export function stampOf(project: Project, taken: Taken, read?: Analysis["read"]): string | undefined {
  if (taken.isUnmarked) return undefined;
  const known = new Map(taken.hashes);
  for (const f of read?.files ?? []) {
    known.set(fromTop(project, f.path), f.hash);
    for (const c of companionsOf(f.declarations)) known.set(fromTop(project, c.path), c.hash);
  }
  const hash = createHash("sha256");
  const add = (...parts: string[]) => hash.update(parts.map(p => `${p}\0`).join(""));
  add("stamp", "1", "mapping", String(MAPPING_VERSION), "ecmascope", VERSION, "typescript", compilerVersion());
  add("entry", project.inputs.entry);
  add("files", ...project.files.map(f => f.path));
  add("left out", ...project.missing.packages);
  const contentOf = (path: string) => known.get(path) ?? (taken.snapshot.stats.get(path) === "-" ? "-" : hashOf(join(taken.top, path)));
  for (const path of project.inputs.walked.sources) add("source", path, contentOf(path));
  // A project without templates keeps the stamp it had before they were counted.
  for (const path of project.inputs.walked.templates) add("template", path, contentOf(path));
  for (const path of settingsOf(project)) add("setting", path, contentOf(path));
  for (const path of taken.installs) {
    const stats = taken.snapshot.stats.get(path);
    if (stats !== "-") add("installed", path, stats === "dir" ? "dir" : contentOf(path));
  }
  return `sha256:${hash.digest("hex")}`;
}

/**
 * Whether nothing the snapshot holds has changed: the walk finds the same files, with the same time and size. A file
 * that cannot be looked at counts as changed: the analysis that follows tells why.
 */
export async function isSame(entry: Entry, snapshot: Snapshot): Promise<boolean> {
  const walked = survey(entry);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const lists = ["sources", "settings", "packages", "templates"] as const;
  if (lists.some(list => !same(walked[list], snapshot.walked[list]))) return false;
  const paths = [...snapshot.stats.keys()];
  let next = 0, isChanged = false;
  const look = async () => {
    while (!isChanged && next < paths.length) {
      const path = paths[next++]!;
      if (await statsNow(join(entry.top, path)) !== snapshot.stats.get(path)) isChanged = true;
    }
  };
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, look));
  return !isChanged;
}

/**
 * The inputs that differ from a snapshot, counted from the top: files whose time or size changed, and files of the walk that
 * came or went. Empty when the project is as it was.
 */
export async function changedSince(entry: Entry, snapshot: Snapshot): Promise<string[]> {
  const walked = survey(entry);
  const changed = new Set<string>();
  for (const list of ["sources", "settings", "packages", "templates"] as const) {
    const before = new Set(snapshot.walked[list]), now = new Set(walked[list]);
    for (const path of now) if (!before.has(path)) changed.add(path);
    for (const path of before) if (!now.has(path)) changed.add(path);
  }
  const paths = [...snapshot.stats.keys()];
  let next = 0;
  const look = async () => {
    while (next < paths.length) {
      const path = paths[next++]!;
      if (await statsNow(join(entry.top, path)) !== snapshot.stats.get(path)) changed.add(path);
    }
  };
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, look));
  return [...changed].sort(ordinal);
}

/** Every package.json, pnpm-workspace.yaml and tsconfig, with the files they extend; counted from the top. */
export function settingsOf(project: Project): string[] {
  return [...new Set([...project.inputs.walked.settings, ...project.inputs.configs])].sort(ordinal);
}

/** A path of the project, counted from the top. */
export function fromTop(project: Project, path: string): string {
  return posix.normalize(posix.join(relative(project.top, project.root).replaceAll("\\", "/"), path));
}

function statOf(file: string): string {
  // A link is not followed, as the walk does not follow it.
  const stats = lstatSync(file, { throwIfNoEntry: false });
  if (!stats) return "-";
  if (stats.isDirectory()) return "dir";
  if (stats.isSymbolicLink()) {
    const target = statSync(file, { throwIfNoEntry: false });
    return !target ? "-" : target.isDirectory() ? "dir" : `${target.mtimeMs} ${target.size}`;
  }
  return `${stats.mtimeMs} ${stats.size}`;
}

/** The same as statOf, without waiting for each file in turn; undefined where it cannot be told. */
async function statsNow(file: string): Promise<string | undefined> {
  try {
    const stats = await lstat(file);
    if (stats.isDirectory()) return "dir";
    if (!stats.isSymbolicLink()) return `${stats.mtimeMs} ${stats.size}`;
    const target = await stat(file).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? undefined : Promise.reject(e)));
    return !target ? "-" : target.isDirectory() ? "dir" : `${target.mtimeMs} ${target.size}`;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "-" : undefined;
  }
}

const sizeOf = (stats: string): number => Number(stats.slice(stats.indexOf(" ") + 1));

/** SHA-256 of the bytes of a file; `unreadable` where it cannot be read. */
export function hashOf(file: string): string {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return "unreadable";
  }
}
