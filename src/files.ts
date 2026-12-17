/**
 * What kind of file a path names, told by its extension alone. Each question has its own meaning, and they differ on
 * purpose (whether a declaration file counts, whether .mts and .cts do): a place in the code asks the question it means.
 * A new kind of file, such as .vue, is added here, and each question decides whether it holds for it.
 *
 * Not here: the extensions the compiler tries when it looks for the source of a built file (src/compiler/sources.ts),
 * what an import that leads nowhere names (src/model/build.ts), the names of settings files, and the names of generated
 * files (src/model/remarks.ts).
 */

/**
 * A file EcmaScope reads: TypeScript and JavaScript, declaration files too, and Vue single-file components.
 * `.ts .mts .cts .tsx .js .mjs .cjs .jsx .vue`
 */
export function isSource(path: string): boolean {
  return /\.[cm]?[jt]s$|\.[jt]sx$|\.vue$/i.test(path);
}

/**
 * A Vue single-file component: `.vue`. It is a source; whether it is TypeScript its script blocks say (`lang`), not its
 * name, so it is neither `isTypeScriptSource` nor `isJavaScript`; it is no declaration file; its module keeps the extension.
 */
export function isVue(path: string): boolean {
  return /\.vue$/i.test(path);
}

/** The extension of a file of a language that is not read yet, in lower case: `.svelte`, `.astro`. */
export function notReadYet(path: string): string | undefined {
  return /\.(svelte|astro)$/i.exec(path)?.[0].toLowerCase();
}

/** A file an Angular component can name as its template: `.html .htm .svg` */
export function isTemplate(path: string): boolean {
  return /\.(html?|svg)$/i.test(path);
}

/** A declaration file: `.d.ts .d.mts .d.cts` */
export function isDeclaration(path: string): boolean {
  return /\.d\.[cm]?ts$/i.test(path);
}

/** TypeScript that someone wrote, not a declaration file: `.ts .mts .cts .tsx` without `.d.ts .d.mts .d.cts` */
export function isTypeScriptSource(path: string): boolean {
  return /(?<!\.d)\.[cm]?tsx?$/i.test(path);
}

/** JavaScript: `.js .mjs .cjs .jsx` */
export function isJavaScript(path: string): boolean {
  return /\.[cm]?jsx?$/i.test(path);
}

/** JavaScript without JSX, as a tool writes it for browsers: `.js .mjs .cjs` */
export function isPlainJavaScript(path: string): boolean {
  return /\.[cm]?js$/i.test(path);
}

/** Named as packed for browsers: `.min.js .min.mjs .min.cjs` */
export function isMinifiedName(path: string): boolean {
  return /\.min\.[cm]?js$/i.test(path);
}

/**
 * The path without the extension of a source file, and without `.d` before it in a declaration file: `a.ts`, `a.tsx`,
 * `a.js` and `a.d.ts` are one module `a`. `a.d.js` is code, not a declaration file, and the module `a.d`. Any other path
 * stays as it is, `a.vue` too: it is a module of its own beside `a.ts`.
 */
export function withoutExtension(path: string): string {
  return path.replace(/\.d\.[cm]?ts$|\.([cm]?[jt]s|[jt]sx)$/i, "");
}

/**
 * The path without its extension, when Next.js takes it for a page or a file beside the pages by default: `.ts .tsx .js
 * .jsx`, no declaration file. Others, such as .mjs, only when next.config adds them, and it is not read.
 */
export function pageModule(path: string): string | undefined {
  return /^(.*)(?<!\.d)\.[jt]sx?$/i.exec(path)?.[1];
}
