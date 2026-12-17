import type { Analysis, Project } from "../analysis.ts";
import { Compiler, type CompilerMeasures, type Progress } from "../compiler/client.ts";
import { angularPlaces, type FileFacts, type ReadResult, type RelateResult } from "../compiler/facts.ts";
import { findEntry, openProject } from "../intake/project.ts";
import { MAX_FILES } from "../limits.ts";
import { isAngularChanged, planOf, type Before } from "./refresh.ts";
import { cover, take, type Taken } from "./stamp.ts";

export interface AnalyzeOptions {
  signal?: AbortSignal;
  onProgress?: Progress;
  /** Source files beyond these are left out. */
  maxFiles?: number;
  /** What the analysis cost, told once at its end. */
  onMeasured?: (measures: AnalysisMeasures) => void;
  /** Told what is to be read, and what was taken of its inputs, before the compiler reads it. */
  onProject?: (project: Analysis["project"], taken: Taken) => void;
  /**
   * An analysis of the same entry: what of it still holds is kept (konzept/07, 7.1). Nothing changed: the result is
   * `before.analysis` itself. Only the content of files changed: those are read again, and the programs that loaded one of
   * them are related again. Anything else: a full analysis. `before` is not changed.
   */
  before?: Before;
  /** Another program in the place of the compiler's: for tests only. */
  worker?: string;
  /** The compiler process below the normal priority: a refresh the watcher started (konzept/08, B5). */
  lowPriority?: boolean;
}

/** Milliseconds of each stage, and what the compiler process used. */
export interface AnalysisMeasures {
  ms: { intake: number; read: number; relate: number };
  compiler: CompilerMeasures;
  /** With `before`, unless the analysis was full: how many files were read again, and how many programs related again. */
  refreshed?: { files: number; programs: number };
}

/**
 * Reads what a folder, a package.json or a tsconfig.json stands for. Runs nothing of it. The compiler process lives as long
 * as the analysis: when it is told, nothing holds the project's folder any more.
 */
export async function analyze(entry: string, options: AnalyzeOptions = {}): Promise<Analysis> {
  const found = findEntry(entry);
  const compiler = new Compiler({
    boundary: found.top, ...(options.signal ? { signal: options.signal } : {}), ...(options.worker === undefined ? {} : { worker: options.worker }),
    ...(options.lowPriority ? { lowPriority: true } : {}),
  });
  let since = performance.now();
  const lap = () => {
    const now = performance.now(), ms = Math.round(now - since);
    since = now;
    return ms;
  };
  try {
    const project = await openProject(found, request => compiler.configs(request), options.maxFiles ?? MAX_FILES);
    const taken = take(project);
    options.onProject?.(project, taken);
    const intake = lap();
    const { before } = options;
    if (before) cover(taken, project, loadedFiles(before.analysis.related));
    const plan = before ? planOf(before, project, taken) : undefined;
    if (plan?.kind === "nothing") {
      options.onMeasured?.({ ms: { intake, read: 0, relate: 0 }, compiler: compiler.measures, refreshed: { files: 0, programs: 0 } });
      return before!.analysis;
    }
    let read: ReadResult | undefined, programs: number[] | undefined;
    if (plan?.kind === "files") {
      const again = plan.read.length === 0 ? undefined : await compiler.read({ root: project.root, files: plan.read }, options.onProgress);
      // A file that is skipped or packed now changes what is related: that is read in full.
      if (!again || again.skipped.length === 0 && again.minified.length === 0) {
        read = again ? withFiles(before!.analysis.read, again.files) : before!.analysis.read;
        programs = again && isAngularChanged(before!.analysis.read.files, read.files) ? project.programs.map((_, i) => i) : plan.programs;
      }
    }
    read ??= await compiler.read({ root: project.root, files: project.files.map(f => f.path) }, options.onProgress);
    const reading = lap();
    const related = programs === undefined ? await relate(compiler, project, read, undefined, options.onProgress)
      : withPrograms(before!.analysis.related, programs.length === 0 ? undefined : await relate(compiler, project, read, programs, options.onProgress), project, read, programs);
    cover(taken, project, loadedFiles(related));
    options.onMeasured?.({
      ms: { intake, read: reading, relate: lap() }, compiler: compiler.measures,
      ...(programs === undefined || plan?.kind !== "files" ? {} : { refreshed: { files: plan.read.length, programs: programs.length } }),
    });
    return { project, read, related };
  } finally {
    await compiler.close();
  }
}

/** Follows the names of the programs `answer` names, or of all. */
function relate(compiler: Compiler, project: Project, read: ReadResult, answer: number[] | undefined, onProgress: Progress | undefined): Promise<RelateResult> {
  const programs = programsOf(project, read);
  const angular = angularPlaces(read.files);
  return compiler.relate({
    root: project.root, boundary: project.top, packages: project.packages, programs, ...(answer ? { answer } : {}), ...(angular.length > 0 ? { angular } : {}),
  }, onProgress);
}

/** The programs to relate: without files the compiler skipped or found packed. */
function programsOf(project: Project, read: ReadResult): Project["programs"] {
  const unread = new Set([...read.skipped.map(s => s.path), ...read.minified]);
  return project.programs.map(p => ({ ...p, files: p.files.filter(f => !unread.has(f)) }));
}

/**
 * What was related, with what the programs `answer` names gave now in the place of what they gave before; in the order a
 * full analysis gives it: by program, and within one by file.
 */
function withPrograms(before: RelateResult, again: RelateResult | undefined, project: Project, read: ReadResult, answer: number[]): RelateResult {
  const anew = new Set(answer), programs = programsOf(project, read);
  const of = (from: RelateResult | undefined) => ({
    files: new Map(from?.files.map(f => [f.path, f])), exported: new Map(from?.exported.map(e => [e.entry, e])),
    unrelated: new Set(from?.unrelated), slow: new Set(from?.slow),
  });
  const then = of(before), now = of(again);
  const result: RelateResult = { files: [], exported: [], unrelated: [], slow: [], loaded: [] };
  for (const [i, { files: paths }] of programs.entries()) {
    const by = anew.has(i) ? now : then;
    for (const path of paths) {
      const facts = by.files.get(path), entry = by.exported.get(path);
      if (facts) result.files.push(facts);
      if (entry) result.exported.push(entry);
      if (by.unrelated.has(path)) result.unrelated.push(path);
      if (by.slow.has(path)) result.slow.push(path);
    }
  }
  result.loaded = [...before.loaded.filter(l => !anew.has(l.program)), ...again?.loaded ?? []].sort((a, b) => a.program - b.program);
  return result;
}

const loadedFiles = (related: RelateResult) => related.loaded.flatMap(l => l.files);

/** What was read, with the facts of some files in the place of those read before. */
function withFiles(read: ReadResult, again: FileFacts[]): ReadResult {
  const by = new Map(again.map(f => [f.path, f]));
  return { ...read, files: read.files.map(f => by.get(f.path) ?? f) };
}
