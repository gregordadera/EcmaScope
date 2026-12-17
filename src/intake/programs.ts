import { posix } from "node:path";
import type { ConfigFact } from "../compiler/facts.ts";
import { isDeclaration } from "../files.ts";
import { ordinal } from "../text.ts";

/** Files the compiler reads together, with the options of one tsconfig. */
export interface Program {
  config: string | undefined;
  files: string[];
  /** Declaration files its tsconfig covers although they belong to another program. */
  context: string[];
}

/** A tsconfig made for tests alone: tsconfig.test.json, tsconfig.spec.json, tsconfig.vitest.json. */
const FOR_TESTS = /[._-](tests?|specs?|e2e|vitest|jest|cypress|playwright)([._-].*)?\.json$/i;

/**
 * Finds the tsconfig of every file, as an editor does: the nearest one that covers it, where a tsconfig.json also stands
 * for those it references. A file that none covers, as tests often are, is read with the options of the nearest one:
 * without them its path aliases would lead nowhere.
 */
export class Programs {
  private readonly configs: Map<string, ConfigFact>;
  private readonly covered: Map<string, Set<string>>;
  /** The tsconfigs of a folder in the order they are asked. */
  private readonly byFolder = new Map<string, ConfigFact[]>();
  private readonly first: ConfigFact[];

  /** `entry`: the tsconfig the user named. It comes before all others. */
  constructor(configs: ConfigFact[], entry?: string) {
    this.configs = new Map(configs.map(c => [c.path, c]));
    // tsconfig.base.json is there to be extended. Nobody means that it covers everything, though it says so.
    const meant = new Set([...configs.flatMap(c => c.references), entry]);
    const covers = (c: ConfigFact) => c.namesInputs || usual(c) < 2 || meant.has(c.path);
    this.covered = new Map(configs.map(c => [c.path, new Set(covers(c) ? c.inputs : [])]));
    const folders = Map.groupBy([...configs].sort((a, b) => usual(a) - usual(b) || ordinal(a.path, b.path)), c => folderOf(c.path));
    for (const [folder, list] of folders) this.byFolder.set(folder, [...new Set(list.flatMap(c => this.withReferences(c)))]);
    const named = entry === undefined ? undefined : this.configs.get(entry);
    this.first = named ? this.withReferences(named) : [];
  }

  /** What the tsconfigs the user named cover. */
  get namedInputs(): Set<string> {
    return new Set(this.first.flatMap(c => c.inputs));
  }

  isNamed(config: string): boolean {
    return this.first.some(c => c.path === config);
  }

  /** `packageOf` separates files that no tsconfig says anything about. */
  assign(files: string[], packageOf: (file: string) => string): Program[] {
    const programs = new Map<string, Program>();
    for (const file of files) {
      const config = this.configOf(file)?.path;
      const key = config ?? `package ${packageOf(file)}`;
      const program = programs.get(key);
      if (program) program.files.push(file);
      else programs.set(key, { config, files: [file], context: [] });
    }
    const declarations = files.filter(isDeclaration);
    for (const program of programs.values()) {
      const covered = this.covered.get(program.config ?? "");
      if (covered) program.context = declarations.filter(f => covered.has(f) && !program.files.includes(f));
    }
    return [...programs.values()];
  }

  /** Whether only a tsconfig for tests covers a file, beside another one that covers the rest. */
  isTest(file: string): boolean {
    for (const folder of foldersAbove(file)) {
      const here = this.byFolder.get(folder) ?? [];
      const covers = (c: ConfigFact) => this.covered.get(c.path)!.has(file);
      const forTests = here.filter(c => FOR_TESTS.test(c.path)), others = here.filter(c => !FOR_TESTS.test(c.path));
      if (others.some(covers)) return false;
      if (forTests.some(covers)) return others.some(c => this.covered.get(c.path)!.size > 0);
    }
    return false;
  }

  private configOf(file: string): ConfigFact | undefined {
    const covers = (c: ConfigFact) => this.covered.get(c.path)!.has(file);
    const named = this.first.find(covers);
    if (named) return named;
    let nearest: ConfigFact[] | undefined;
    for (const folder of foldersAbove(file)) {
      const here = this.byFolder.get(folder) ?? [];
      const found = here.find(covers);
      if (found) return found;
      // Those it references elsewhere hold for their own folders: one package says nothing about the scripts beside it.
      const own = here.filter(c => folderOf(c.path) === folder);
      if (own.length > 0) nearest ??= own;
    }
    return nearest?.find(c => this.covered.get(c.path)!.size > 0) ?? nearest?.[0];
  }

  private withReferences(config: ConfigFact): ConfigFact[] {
    const found = new Set<ConfigFact>();
    const visit = (c: ConfigFact | undefined): void => {
      if (!c || found.has(c)) return;
      found.add(c);
      for (const r of c.references) visit(this.configs.get(r));
    };
    visit(config);
    return [...found];
  }
}

/** Folders that hold a file, the nearest first; the top is "". */
export function foldersAbove(file: string): string[] {
  const folders: string[] = [];
  for (let folder = folderOf(file); ; folder = folderOf(folder)) {
    folders.push(folder);
    if (folder === "") return folders;
  }
}

export function folderOf(path: string): string {
  const folder = posix.dirname(path);
  return folder === "." ? "" : folder;
}

/** tsconfig.json is the one editors use, then jsconfig.json; others follow. */
function usual(config: ConfigFact): number {
  const name = posix.basename(config.path).toLowerCase();
  return name === "tsconfig.json" ? 0 : name === "jsconfig.json" ? 1 : 2;
}
