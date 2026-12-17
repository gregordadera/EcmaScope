import { dirname, join, posix, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { Disk, slashes } from "./disk.ts";
import type { ConfigFacts, ConfigRequest } from "./facts.ts";
import { PackageSources } from "./sources.ts";

/** Reads tsconfig files as data: no plugin of theirs is loaded, and what lies outside the boundary does not exist. */
export function readConfigs({ boundary, configs, packages }: ConfigRequest): ConfigFacts {
  const disk = new Disk(boundary);
  const sources = new PackageSources(
    packages.map(p => ({ folder: posix.join(slashes(disk.boundary), p.folder), manifest: p.manifest })), path => disk.fileExists(path));
  const found: ConfigFacts = { configs: [], problems: [] };
  const local = (path: string) => slashes(relative(disk.boundary, path));

  const seen = new Set<string>();
  const open = configs.map(c => join(disk.boundary, c)).reverse();
  while (open.length > 0) {
    const file = disk.real(open.pop()!);
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const { parsed, broken, read } = parseConfig(disk, sources, file, true);
    for (const d of new Set([...broken, ...parsed.errors])) {
      if (NO_INPUTS.has(d.code)) continue;
      // A message can name a folder of this machine; the model must not.
      const message = ts.flattenDiagnosticMessageText(d.messageText, " ")
        .replace(/'((?:[A-Za-z]:)?[\\/][^']*)'/g, (_, path: string) => (disk.contains(resolve(path)) ? `'${local(path)}'` : "outside the repository"));
      found.problems.push({
        path: local(file),
        line: d.file && d.start !== undefined ? ts.getLineAndCharacterOfPosition(d.file, d.start).line + 1 : 1,
        message: /(^|['"\s])([A-Za-z]:)?[\\/]/.test(message) ? `TS${d.code}` : message,
        fatal: broken.includes(d as ts.DiagnosticWithLocation),
      });
    }
    const inside = (paths: string[]) => paths.map(p => disk.real(p)).filter(p => p !== undefined);
    const references = inside((parsed.projectReferences ?? []).map(r => ts.resolveProjectReferencePath(r)));
    const outside = namesOutside(disk, file, parsed);
    if (outside > 0) found.problems.push({ path: local(file), line: 1, message: `${outside} of its paths ${outside === 1 ? "leads" : "lead"} out of the repository and ${outside === 1 ? "is" : "are"} not read`, fatal: false });
    const { outDir, declarationDir, noEmit } = parsed.options;
    found.configs.push({
      path: local(file),
      inputs: inside(parsed.fileNames).map(local),
      namesInputs: parsed.raw?.files !== undefined || parsed.raw?.include !== undefined,
      references: references.map(local),
      // A folder around the configuration is the project itself.
      outputs: noEmit ? [] : [outDir, declarationDir].filter(f => f !== undefined).map(f => resolve(f))
        .filter(f => disk.contains(f) && !isWithin(dirname(file), f)).map(local),
      read: read.map(local),
    });
    open.push(...references.reverse());
  }
  return found;
}

/** `list`: also look for the files it covers. */
export function parseConfig(disk: Disk, sources: PackageSources, file: string, list: boolean): { parsed: ts.ParsedCommandLine; broken: ts.Diagnostic[]; read: string[] } {
  // `"extends": "@example/tsconfig/base.json"` often means a package of the same repository: an installation links it.
  const at = (path: string) => sources.ofInstalled(path, slashes(disk.boundary)) ?? path;
  const host: ts.ParseConfigHost & { realpath(path: string): string } = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    fileExists: path => disk.fileExists(at(path)),
    readFile: path => disk.readFile(at(path)),
    // What it says about paths counts from where it lies, not from the link to it.
    realpath: path => slashes(disk.real(at(path)) ?? path),
    // A pattern that starts outside finds nothing: Node.js does not let this process list other folders.
    readDirectory: (folder, extensions, excludes, includes, depth) => (list ? ts.sys.readDirectory(folder, extensions, excludes, includes, depth) : []),
  };
  const name = slashes(file);
  const source = ts.readJsonConfigFile(name, host.readFile);
  const parsed = ts.parseJsonSourceFileConfigFileContent(source, host, posix.dirname(name), undefined, name, undefined, MORE_EXTENSIONS);
  // What it extends, as the compiler found it: through a link of an installation, too.
  const read = [...new Set([name, ...source.extendedSourceFiles ?? []].map(path => disk.real(at(path))).filter(path => path !== undefined))];
  return { parsed, broken: (source as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics, read };
}

/**
 * Files that `include` covers besides those of the compiler: Vue files, as their tools tell the compiler. What else a tsconfig
 * says about Vue (`vueCompilerOptions`) is not read.
 */
const MORE_EXTENSIONS: readonly ts.FileExtensionInfo[] = [{ extension: "vue", isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }];

/** How many of the files, patterns and references it names lie outside the boundary. */
function namesOutside(disk: Disk, file: string, { raw, projectReferences = [] }: ts.ParsedCommandLine): number {
  const named = [raw?.files, raw?.include].flatMap(list => (Array.isArray(list) ? list : [])).filter(p => typeof p === "string").map(p => resolve(dirname(file), fixedPart(p)));
  // A link inside can lead outside as well.
  const leadsOut = (path: string) => !disk.contains(path) || ts.sys.fileExists(path) && disk.real(path) === undefined;
  return [...named, ...projectReferences.map(r => resolve(ts.resolveProjectReferencePath(r)))].filter(leadsOut).length;
}

/** A pattern up to its first wildcard. */
function fixedPart(pattern: string): string {
  return pattern.slice(0, /[*?]/.exec(pattern)?.index ?? pattern.length);
}

/** "No inputs were found" and "The files list is empty": the usual form of a tsconfig that only has references. */
const NO_INPUTS = new Set([18002, 18003]);

function isWithin(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + sep);
}
