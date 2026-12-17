import type { PackageSource, ProgramRequest, ReadResult, RelateResult } from "./compiler/facts.ts";

/** The lines of relation `index` of a file of `related`. */
export { linesOf } from "./compiler/facts.ts";

/**
 * What the analysis of a project found: which files there are and how they are read together, what the compiler read of
 * them, and what their names stand for. Plain data. It is the costly part of an export; a model is made from it in a
 * moment (src/model/build.ts), and can be made again from it.
 */
export interface Analysis {
  project: Project;
  read: ReadResult;
  related: RelateResult;
}

/** What is to be read. Paths count from `root`, with forward slashes; with a tsconfig they can start with `../`. */
export interface Project {
  /** Absolute, with links resolved: the folder of the entry. */
  root: string;
  /** Absolute: the root of the repository, or of what stands for it. Nothing outside is read. */
  top: string;
  files: SourceFile[];
  /** How the files are read together. */
  programs: ProgramRequest[];
  /** Every package of the repository: files can import one that is not part of the entry. */
  packages: PackageSource[];
  /** What is not in the model, and why. */
  missing: Missing;
  /** What the result can depend on beside the files read, for the stamp of the inputs (src/session/stamp.ts). */
  inputs: Inputs;
}

/** What the walk found, counted from `top`, sorted. */
export interface Survey {
  /** Every source file in the repository, also outside the entry: the compiler can read them through an import. */
  sources: string[];
  /** Every package.json, pnpm-workspace.yaml and tsconfig. */
  settings: string[];
  /** The folders of all packages: the compiler reads what is installed there. */
  packages: string[];
  /** Files that can be the template of an Angular component, below a package.json that names `@angular/core` (src/intake/walk.ts). */
  templates: string[];
}

export interface Inputs {
  /**
   * Where the entry is, counted from `top`: `folder app`, or `tsconfig app/tsconfig.json`, whose programs come first. A folder
   * and its package.json differ in the files they cover only, and the stamp counts those.
   */
  entry: string;
  walked: Survey;
  /** The files read for the tsconfigs, those they extend among them; counted from `top`. */
  configs: string[];
}

export interface SourceFile {
  path: string;
  /** Counted from the folder of its package. */
  pathInPackage: string;
  package: Package;
  isTest: boolean;
  /** What a framework calls it for. */
  role: Role | undefined;
}

export interface Package {
  /** The name in IDs. */
  name: string;
  /** Its package.json, or its folder when it has none. */
  path: string;
  /** The folder its own folder lies in, for grouping. */
  group: string | null;
  manifest: string;
}

/**
 * What a framework does with a file, told by its place and name alone (src/intake/next.ts). No code of the project calls
 * such a file:
 * - `Page`: the page of an address;
 * - `View`: what stands around a page or in its place, such as a layout or an error;
 * - `Endpoint`: answers requests with something other than a page;
 * - `Middleware`: sees requests before anything else does;
 * - `Startup`: runs when the server or the browser starts.
 */
export type Role = "Page" | "View" | "Endpoint" | "Middleware" | "Startup";

/** Paths count from `root`. */
export interface Missing {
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
  /** dist, build and coverage folders without TypeScript, taken for the output of a build: their files are not read. */
  outputs: { folder: string; files: number }[];
  /** Packages in what the entry stands for, without a source file. */
  empty: string[];
  /** Packages below an entry that stands for one package only. */
  packages: string[];
  /** Files a tsconfig named as the entry covers outside its folder: paths count from that folder, and never lead out of it. */
  outside: string[];
  configs: string[];
  /** How many files there are beyond those that fit into one model. */
  beyond: number;
}
