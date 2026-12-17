import { dirname, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { parseConfig } from "./configs.ts";
import { Disk, slashes } from "./disk.ts";
import type { RelateRequest } from "./facts.ts";
import { isDeclaration, isTypeScriptSource, isVue } from "../files.ts";
import { MAX_BYTES, MAX_DECLARATION_BYTES } from "../limits.ts";
import { decode } from "./decode.ts";
import { pulse } from "./pulse.ts";
import { PackageSources } from "./sources.ts";
import { isTypesFolder, typesFile, VueFiles } from "./vue.ts";

/** The compiler's own lib.*.d.ts files: the only place outside the project that is read. */
const LIBRARIES = slashes(dirname(fileURLToPath(import.meta.resolve("typescript"))));

/** Makes the programs of one request. They share what they read: one project's programs overlap a lot. */
export class Programs {
  readonly sources: PackageSources;
  /** What was imported and not found, by importing file. */
  readonly missing = new Map<string, Set<string>>();
  private readonly disk: Disk;
  private readonly root: string;
  private readonly files = new Map<string, ts.SourceFile | undefined>();
  /** The tsconfig files of the programs, absolute, and the folders they hold for, the deepest first. */
  private readonly configs: { config: string; folder: string }[];
  private readonly options = new Map<string | undefined, ts.CompilerOptions>();
  private readonly caches = new Map<string, ts.ModuleResolutionCache>();
  /** The tools for Vue files, when a program of the request has one: a .ts file of any of them can import one. */
  readonly vue: VueFiles | undefined;

  constructor({ root, boundary, packages, programs }: RelateRequest) {
    this.disk = new Disk(boundary);
    this.root = slashes(root);
    this.configs = [...new Set(programs.flatMap(p => (p.config === undefined ? [] : [this.absolute(p.config)])))]
      .map(config => ({ config, folder: posix.dirname(config) })).sort((a, b) => b.folder.length - a.folder.length);
    this.sources = new PackageSources(
      packages.map(p => ({ folder: this.absolute(p.folder), manifest: p.manifest })),
      path => this.disk.fileExists(path),
    );
    const canonical = (path: string) => (ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase());
    if (programs.some(p => p.files.some(isVue) || p.context.some(isVue))) {
      const read = (path: string) => (this.disk.fileExists(path) && (ts.sys.getFileSize?.(path) ?? 0) <= MAX_BYTES ? decode(path) : undefined);
      this.vue = new VueFiles(path => { const text = read(path); return text?.includes("\0") ? undefined : text; }, canonical);
    }
  }

  absolute(path: string): string {
    return posix.join(this.root, path);
  }

  /** `roots` are absolute. */
  create(roots: string[], config: string | undefined): ts.Program {
    const options = this.optionsOf(config);
    return ts.createProgram({ rootNames: roots, options, host: this.host(options, config === undefined ? undefined : this.absolute(config)) });
  }

  private optionsOf(config: string | undefined): ts.CompilerOptions {
    let options = this.options.get(config);
    if (!options) this.options.set(config, options = this.parseOptions(config));
    return options;
  }

  private parseOptions(config: string | undefined): ts.CompilerOptions {
    const own = config === undefined
      ? { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve }
      : parseConfig(this.disk, this.sources, this.absolute(config), false).parsed.options;
    const options: ts.CompilerOptions = {
      ...own,
      // All installed @types, whatever is named: tests and scripts, which often no tsconfig covers, need more of them than
      // the code it was written for. They describe other people's code only, so they cannot lead a name astray.
      types: [...own.types ?? [], "*"],
      // We only ask what names stand for. Whatever else a project sets must not keep the compiler from answering.
      allowJs: true, noEmit: true, skipLibCheck: true, noResolve: false, allowNonTsExtensions: true, allowImportingTsExtensions: true,
      allowArbitraryExtensions: true, composite: false, incremental: false, declaration: false, declarationMap: false,
      sourceMap: false, inlineSourceMap: false, isolatedDeclarations: false, preserveSymlinks: false, libReplacement: false,
      ignoreDeprecations: "6.0", maxNodeModuleJsDepth: 0,
    };
    for (const key of ["plugins", "outDir", "outFile", "rootDir", "declarationDir", "tsBuildInfoFile"]) delete options[key];
    return options;
  }

  private host(options: ts.CompilerOptions, config: string | undefined): ts.CompilerHost {
    const isLibrary = (path: string) => path.startsWith(`${LIBRARIES}/`);
    // What the code made of Vue files names besides the libraries: the declarations of the tools.
    const library = (path: string) => (isLibrary(path) ? path : this.vue && typesFile(path));
    const fileExists = (path: string) => {
      const known = library(path);
      return known ? ts.sys.fileExists(known) : this.disk.fileExists(path);
    };
    const canonical = (path: string) => (ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase());
    // Files can be shared between programs whose options make the same of their text.
    const { paths, baseUrl, rootDirs, typeRoots, types, configFilePath, lib, pathsBasePath, ...affecting } = options;
    const kind = JSON.stringify(affecting);
    const host: ts.CompilerHost = {
      fileExists,
      readFile: path => {
        const known = library(path);
        return known ? ts.sys.readFile(known) : this.disk.readFile(path);
      },
      directoryExists: path => (this.vue !== undefined && isTypesFolder(path)) || this.disk.directoryExists(path),
      getDirectories: path => this.disk.directories(path),
      realpath: path => slashes(this.disk.real(path) ?? path),
      getSourceFile: (path, how) => {
        pulse();
        const format = typeof how === "object" ? how.impliedNodeFormat : undefined;
        const known = library(path);
        const key = `${canonical(path)}\0${format}\0${known ? "" : kind}`;
        if (!this.files.has(key)) this.files.set(key, this.parse(path, how, known));
        return this.files.get(key);
      },
      getDefaultLibFileName: o => `${LIBRARIES}/${ts.getDefaultLibFileName(o)}`,
      getDefaultLibLocation: () => LIBRARIES,
      getCurrentDirectory: () => this.root,
      getCanonicalFileName: canonical,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      getNewLine: () => "\n",
      writeFile: () => {},
      jsDocParsingMode: ts.JSDocParsingMode.ParseForTypeInfo,
    };
    const cache = ts.createModuleResolutionCache(this.root, canonical, options);
    host.getModuleResolutionCache = () => cache;
    // A name of a Vue file the tools resolve, with this host: the rules below hold for it as for any other.
    const vue = this.vue?.resolver(host);
    const resolveName: Resolve = (name, from, o, cache, redirect, mode) => (vue && isVue(name) ? vue(name, from, o, cache, redirect, mode) : ts.resolveModuleName(name, from, o, host, cache, redirect, mode).resolvedModule);
    host.resolveModuleNameLiterals = (names, from, redirect, o, file) => names.map(name => {
      pulse();
      const mode = ts.getModeForUsageLocation(file, name, o);
      const found = resolveName(name.text, from, o, cache, redirect, mode) ?? this.asItsOwn(name.text, from, config, host, mode, resolveName);
      return { resolvedModule: this.resolve(name.text, from, found) };
    });
    return host;
  }

  /** `library`: the file to read for a path outside the project that the compiler may read. */
  private parse(path: string, how: ts.ScriptTarget | ts.CreateSourceFileOptions, library: string | undefined): ts.SourceFile | undefined {
    if (!library && !this.disk.fileExists(path)) return undefined;
    const bytes = ts.sys.getFileSize?.(library ?? path) ?? 0;
    if (bytes > (isDeclaration(path) ? MAX_DECLARATION_BYTES : MAX_BYTES)) return undefined;
    try {
      // Of a Vue file the compiler reads the code the tools make of it.
      if (this.vue && isVue(path)) {
        const made = this.vue.generated(path);
        return made && ts.createSourceFile(path, made.text, how, false, made.kind);
      }
      const text = decode(library ?? path);
      return text.includes("\0") ? undefined : ts.createSourceFile(path, text, how);
    } catch {
      // Nested too deeply, or gone by now: the rest of the project does not depend on it.
      return undefined;
    }
  }

  /**
   * A file of another package can name its own files by an alias of its own tsconfig, `@/strings`, that the program
   * reading it does not know. Its own tsconfig tells where the name leads.
   */
  private asItsOwn(name: string, from: string, config: string | undefined, host: ts.CompilerHost, mode: ts.ResolutionMode, resolveName: Resolve): ts.ResolvedModuleFull | undefined {
    if (/^\.\.?(\/|$)/.test(name) || from.includes("/node_modules/")) return undefined;
    const own = this.configs.find(c => from.startsWith(`${c.folder}/`))?.config;
    if (own === undefined || own === config) return undefined;
    const options = this.optionsOf(posix.relative(this.root, own));
    if (!options.paths && options.baseUrl === undefined) return undefined;
    let cache = this.caches.get(own);
    if (!cache) this.caches.set(own, cache = ts.createModuleResolutionCache(this.root, host.getCanonicalFileName, options));
    return resolveName(name, from, options, cache, undefined, mode);
  }

  /** Where an import leads: to the source, wherever our own code is meant. */
  private resolve(name: string, from: string, found: ts.ResolvedModuleFull | undefined): ts.ResolvedModuleFull | undefined {
    const file = found && slashes(this.disk.real(found.resolvedFileName) ?? found.resolvedFileName);
    const isInstalled = file?.includes("/node_modules/") ?? false;
    const isSource = file !== undefined && !isInstalled && isTypeScriptSource(file);
    if (file !== undefined && (isInstalled || isSource)) return isSource ? own(file) : found;
    // A Vue file is code of the kind the tools make of it.
    if (file !== undefined && isVue(file)) return own(file, this.vue?.generated(file)?.extension);
    const source = this.sources.ofName(name, from)
      ?? (file !== undefined ? this.sources.ofBuilt(file) : /^\.\.?(\/|$)/.test(name) ? this.sources.ofBuilt(posix.join(posix.dirname(from), name)) : undefined);
    if (source !== undefined) return own(source);
    if (file !== undefined) return own(file);
    const missing = this.missing.get(from);
    if (missing) missing.add(name);
    else this.missing.set(from, new Set([name]));
    return undefined;
  }
}

/** Not "external", whatever way led there: the compiler would skip JavaScript. */
function own(file: string, extension = /(\.d)?\.[^./]+$/.exec(file)![0]): ts.ResolvedModuleFull {
  return { resolvedFileName: file, extension, isExternalLibraryImport: false };
}

/** Resolves one name, as ts.resolveModuleName does. */
type Resolve = (name: string, from: string, options: ts.CompilerOptions, cache: ts.ModuleResolutionCache | undefined, redirect: ts.ResolvedProjectReference | undefined, mode: ts.ResolutionMode) => ts.ResolvedModuleFull | undefined;
