/*
 * Resolving the name of a Vue file as the language tools of Vue do. Adapted from Volar, @volar/typescript 2.4.33,
 * lib/resolveModuleName.js (createResolveModuleName): only what a resolution needs, for the one extension `vue`; the part
 * for editors that move files is left out.
 *
 * MIT License
 *
 * Copyright (c) 2021-present Johnson Chu
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
 * persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
 * Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import ts from "typescript";

/** A Vue file larger than this is no module (the tools' limit, vuejs/language-tools#3332). */
const LARGEST = 4 * 1024 * 1024;

/** The name the compiler looks for in place of `X.vue`. */
const STAND_IN = ".d.vue.ts";

export type Resolve = (name: string, from: string, options: ts.CompilerOptions, cache: ts.ModuleResolutionCache | undefined, redirect: ts.ResolvedProjectReference | undefined, mode: ts.ResolutionMode) => ts.ResolvedModuleFull | undefined;

/**
 * Resolves a name with the compiler; where it looks for `X.d.vue.ts`, the Vue file `X.vue` answers. `extensionOf` gives the
 * kind of code a Vue file becomes, or nothing when it cannot be read; `size` the size of a file.
 */
export function vueResolver(host: ts.ModuleResolutionHost, extensionOf: (path: string) => string | undefined, size: (path: string) => number): Resolve {
  const found = new Map<string, { path: string; extension: string }>();
  const exists = (path: string): boolean => host.fileExists(path) && size(path) < LARGEST;
  const lookup: ts.ModuleResolutionHost = {
    readFile: path => host.readFile(path),
    ...(host.directoryExists && { directoryExists: path => host.directoryExists!(path) }),
    ...(host.realpath && { realpath: path => host.realpath!(path) }),
    ...(host.getCurrentDirectory && { getCurrentDirectory: () => host.getCurrentDirectory!() }),
    ...(host.getDirectories && { getDirectories: path => host.getDirectories!(path) }),
    ...(host.useCaseSensitiveFileNames !== undefined && { useCaseSensitiveFileNames: host.useCaseSensitiveFileNames }),
    fileExists(path) {
      if (host.fileExists(path)) return true;
      if (!path.endsWith(STAND_IN)) return false;
      const source = path.slice(0, -STAND_IN.length) + ".vue";
      const extension = exists(source) ? extensionOf(source) : undefined;
      if (extension === undefined) return false;
      // JavaScript in a Vue file: declarations beside it stand for it, as for any JavaScript.
      const declarations = source + ".d.ts";
      found.set(path, (extension === ".js" || extension === ".jsx") && exists(declarations) ? { path: declarations, extension: ".ts" } : { path: source, extension });
      return true;
    },
  };
  const same = (a: string, b: string): boolean => {
    const sensitive = typeof host.useCaseSensitiveFileNames === "function" ? host.useCaseSensitiveFileNames() : host.useCaseSensitiveFileNames;
    return sensitive ? a === b : a.toLowerCase() === b.toLowerCase();
  };
  return (name, from, options, cache, redirect, mode) => {
    // `originalPath` is kept inside the compiler: the path before a link was followed.
    const resolved = ts.resolveModuleName(name, from, options, lookup, cache, redirect, mode).resolvedModule as (ts.ResolvedModuleFull & { originalPath?: string }) | undefined;
    const vue = resolved && found.get(resolved.resolvedFileName);
    found.clear();
    if (!resolved || !vue) return resolved;
    resolved.resolvedFileName = vue.path;
    resolved.extension = vue.extension as ts.Extension;
    // The compiler could not follow a link to a file that is not there, so this does it for the Vue file, where the compiler
    // would do it for a library.
    if (!options.preserveSymlinks && host.realpath && resolved.isExternalLibraryImport && !resolved.originalPath && !ts.isExternalModuleNameRelative(name)) {
      const real = host.realpath(vue.path).replace(/\\/g, "/");
      if (!same(real, vue.path)) {
        resolved.originalPath = vue.path;
        resolved.resolvedFileName = real;
      }
    }
    return resolved;
  };
}
