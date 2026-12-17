import { join } from "node:path";
import type { Analysis, Project } from "../analysis.ts";
import { angularPlaces, companionsOf, type FileFacts } from "../compiler/facts.ts";
import { ordinal } from "../text.ts";
import { fromTop, hashOf, settingsOf, type Taken } from "./stamp.ts";

/** An analysis, and what was taken of the inputs before it read them. */
export interface Before {
  analysis: Analysis;
  taken: Taken;
}

/**
 * What a new analysis has to do, after the project was opened again (konzept/07, 7.1):
 * - `nothing`: no content changed, only times or sizes;
 * - `files`: the project has the same shape, and only the content of files changed: `read` lists the source files to read
 *   again, counted from the root, and `programs` the programs that loaded a changed file, by index (konzept/07, 7.3);
 * - `full`: the files, the packages, the programs or a setting changed, and `why` says which.
 */
export type Plan = { kind: "nothing" } | { kind: "files"; read: string[]; programs: number[] } | { kind: "full"; why: string };

/**
 * Compares what was taken before an analysis with what is there now. Coarse on purpose: a file that came or went can make an
 * import lead somewhere new, and a finer rule would be a place for a model that is silently wrong. `taken` covers the files
 * the programs loaded before (cover in stamp.ts).
 */
export function planOf(before: Before, project: Project, taken: Taken): Plan {
  if (shapeOf(before.analysis.project) !== shapeOf(project)) return { kind: "full", why: "the files, packages or programs changed" };
  const was = before.taken, { read: root, related } = before.analysis;
  const settings = new Set([...settingsOf(project), ...taken.installs]);
  const own = new Map(project.files.map(f => [fromTop(project, f.path), f.path]));
  const read = new Map(root.files.map(f => [f.path, f]));
  const unread = new Set([...root.skipped.map(s => s.path), ...root.minified]);
  // Which file a template belongs to: it is read with it.
  const owners = new Map<string, string>();
  for (const f of root.files) for (const c of companionsOf(f.declarations)) owners.set(fromTop(project, c.path), f.path);
  const paths = new Set([...was.snapshot.stats.keys(), ...taken.snapshot.stats.keys()]);
  const toRead = new Set<string>(), changed = new Set<string>();
  for (const path of [...paths].sort(ordinal)) {
    if (was.snapshot.stats.get(path) === taken.snapshot.stats.get(path)) continue;
    if (settings.has(path)) {
      const kind = (stats: string | undefined) => (stats === "dir" || stats === "-" ? stats : "file");
      if (was.hashes.get(path) !== taken.hashes.get(path) || kind(was.snapshot.stats.get(path)) !== kind(taken.snapshot.stats.get(path))) return { kind: "full", why: `${path} changed` };
      continue;
    }
    const file = own.get(path);
    if (file !== undefined) {
      if (unread.has(file)) return { kind: "full", why: `${file} was not read before` };
      if (read.get(file)?.hash !== hashOf(join(project.root, file))) {
        toRead.add(file);
        changed.add(path);
      }
      continue;
    }
    if (was.hashes.get(path) === taken.hashes.get(path)) continue;
    const owner = owners.get(path);
    if (owner !== undefined) {
      toRead.add(owner);
      changed.add(fromTop(project, owner));
    }
    // A source outside what was read, a declaration file or a JSON module: the compiler can load it through an import.
    else changed.add(path);
  }
  if (changed.size === 0) return { kind: "nothing" };
  // A program the compiler could not make, or that was not answered in full, tells nothing of what it loaded: it is affected.
  const known = new Map(related.loaded.map(l => [l.program, l.files]));
  const programs = project.programs.flatMap((_, i) => {
    const files = known.get(i);
    return !files || files.some(f => changed.has(fromTop(project, f))) ? [i] : [];
  });
  return { kind: "files", read: [...toRead].sort(ordinal), programs };
}

/**
 * Whether templates can read names differently with the files read again: a selector, the name of a pipe or an alias came,
 * went or changed. Then every program is related again, as each can hold a template that names it.
 */
export function isAngularChanged(before: FileFacts[], now: FileFacts[]): boolean {
  const table = (files: FileFacts[]) => angularPlaces(files).map(p => JSON.stringify(p)).sort(ordinal).join("\n");
  return table(before) !== table(now);
}

/** What a project is made of, without the content of its files: equal shapes are read the same way. */
function shapeOf(project: Project): string {
  return JSON.stringify(project, (_, value: unknown) => (value instanceof Map ? [...value.entries()] : value));
}
