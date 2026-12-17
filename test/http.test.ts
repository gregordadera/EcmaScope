import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Analysis } from "../src/analysis.ts";
import { exportModel } from "../src/export.ts";
import { buildModel } from "../src/model/build.ts";
import type { Model, ModelHttpCall } from "../src/model/model.ts";
import { analyze } from "../src/session/analyze.ts";
import { HTTP } from "./cases.ts";
import { TempFolder } from "./temp.ts";
import { PASSED, validate, VALIDATOR } from "./validator.ts";

let temp: TempFolder;
beforeEach(() => { temp = new TempFolder(); });
afterEach(() => temp.remove());

let projects = 0;
async function read(files: Record<string, string>): Promise<Model> {
  return exportModel(temp.project({ "package.json": '{"name":"p"}', ...files }, `project ${++projects}`));
}

const short = (id: string | undefined) => (id ?? "-").replace(/^[tm]:p\|/, "");
/** An entry as the cases write it: `client VERB path @ member :line`. */
export function written(c: ModelHttpCall): string {
  const verb = c.verb ?? `{${c.verbExpression}}`, path = c.path ?? `{${c.pathExpression}}`;
  return `${c.client} ${verb} ${path}${c.baseKnown === false ? " (open)" : ""} @ ${short(c.member ?? c.type)} :${c.line}`;
}

test.each(HTTP)("http: $form", async ({ files, gives }) => {
  const model = await read(files);
  expect(model.analyses.httpCalls.items.map(written)).toEqual(gives);
  expect(model.analyses.httpCalls.total).toBe(gives.length);
});

/** Packages as an installation would put them, with types that a type checker could follow. Never installed, never run. */
const INSTALLED: Record<string, string> = {
  "node_modules/axios/package.json": '{"name":"axios","types":"index.d.ts"}',
  "node_modules/axios/index.d.ts": "export interface AxiosInstance { (url: any, config?: any): Promise<any>; get(url: string, c?: any): Promise<any>; post(url: string, d?: any, c?: any): Promise<any>; request(c: any): Promise<any>; create(c?: any): AxiosInstance; interceptors: { request: { use(f: any): number } } }\ndeclare const axios: AxiosInstance;\nexport default axios;",
  "node_modules/ky/package.json": '{"name":"ky","types":"index.d.ts"}',
  "node_modules/ky/index.d.ts": "export interface KyInstance { (url: string, o?: any): Promise<any>; get(url: string, o?: any): Promise<any>; delete(url: string, o?: any): Promise<any>; create(o?: any): KyInstance; extend(o?: any): KyInstance }\ndeclare const ky: KyInstance;\nexport default ky;",
  "node_modules/ofetch/package.json": '{"name":"ofetch","types":"index.d.ts"}',
  "node_modules/ofetch/index.d.ts": "export interface $Fetch { (url: string, o?: any): Promise<any>; create(o?: any): $Fetch }\nexport declare const ofetch: $Fetch;\nexport declare const $fetch: $Fetch;",
  "node_modules/@angular/common/package.json": '{"name":"@angular/common","exports":{"./http":{"types":"./http/index.d.ts"}}}',
  "node_modules/@angular/common/http/index.d.ts": "export declare class HttpClient { get(url: string, o?: any): any; post(url: string, b: any, o?: any): any; delete(url: string, o?: any): any; request(m: any, url?: string, o?: any): any }\nexport declare class HttpRequest<T> { constructor(m: string, url: string, b?: T) }\nexport declare function provideHttpClient(...f: any[]): any;\nexport declare function withInterceptors(i: any[]): any;",
  "node_modules/@angular/core/package.json": '{"name":"@angular/core","types":"index.d.ts"}',
  "node_modules/@angular/core/index.d.ts": "export declare function inject<T>(t: new (...a: any[]) => T): T;",
};

test("the calls are the same whether the packages are installed or not", async () => {
  // Each client case in a folder of its own, all in one project.
  const files: Record<string, string> = {};
  for (const [i, { files: own }] of HTTP.entries()) for (const [path, text] of Object.entries(own)) files[`c${i}/${path}`] = text;
  const bare = await read(files), installed = await read({ ...files, ...INSTALLED });
  const without = bare.analyses.httpCalls.items, with_ = installed.analyses.httpCalls.items;
  expect(without.length).toBe(HTTP.reduce((sum, c) => sum + c.gives.length, 0));
  expect(with_).toEqual(without);
  // The types were followed: the installed packages are known to the compiler.
  expect(bare.warnings.some(w => /not installed/.test(w))).toBe(true);
  expect(installed.warnings.some(w => /not installed/.test(w))).toBe(false);
});

test.skipIf(!VALIDATOR)("codecivitas validate --strict accepts a model with the calls of every case", async () => {
  const files: Record<string, string> = {};
  for (const [i, { files: own }] of HTTP.entries()) for (const [path, text] of Object.entries(own)) files[`c${i}/${path}`] = text;
  const model = await read(files);
  expect(model.analyses.httpCalls.total).toBe(HTTP.reduce((sum, c) => sum + c.gives.length, 0));
  const file = join(temp.path, "http.model.json");
  writeFileSync(file, JSON.stringify(model));
  expect(validate(file)).toEqual(PASSED);
}, 60_000);

test("calls in test code are left out and counted; the limits say so", async () => {
  const model = await read({
    "src/orders.ts": 'export async function load() {\n  return fetch("/api/orders");\n}',
    "src/orders.test.ts": 'import { load } from "./orders";\nfetch("/api/test-only");\nexport const t = load;',
    "tests/api.ts": 'export const a = () => fetch("/api/a");\nexport const b = () => fetch("/api/b", { method: "POST" });',
  });
  const http = model.analyses.httpCalls;
  expect(http.items.map(written)).toEqual(["fetch GET /api/orders @ src/orders#load :2"]);
  expect(http.total).toBe(1);
  expect(http.byClient).toEqual({ fetch: 1 });
  expect(http.limits).toContain("Test code is left out: 3 calls in test files are counted here and not listed.");
  expect(http.limits).toContain("0 files had no relations from the compiler, being too much for it or too slow; calls in them are missing.");
});

test("files without relations are counted in the limits, and the warning names their calls only where the model has them", () => {
  const related = { ...analysis.related, unrelated: ["src/huge.ts"], slow: ["src/slow1.ts", "src/slow2.ts"] };
  const whole = buildModel({ ...analysis, related }, options), bare = buildModel({ ...analysis, related }, options, []);
  expect(whole.analyses.httpCalls.limits).toContain("3 files had no relations from the compiler, being too much for it or too slow; calls in them are missing.");
  expect(whole.warnings).toContain("1 file was too much for the compiler; its relations and HTTP calls are missing: src/huge.ts");
  expect(whole.warnings).toContain("2 files belong to a program the compiler took too long for; their relations and HTTP calls are missing: src/slow1.ts, src/slow2.ts");
  expect(bare.warnings).toContain("1 file was too much for the compiler; its relations are missing: src/huge.ts");
  // The same warnings otherwise, and the same revision.
  expect(bare.warnings.length).toBe(whole.warnings.length);
  expect(bare.source.revision).toBe(whole.source.revision);
});

const options = { providerVersion: "0.0.0", analyzedAt: new Date("2026-01-01T00:00:00Z") };
let analysis: Analysis;
beforeAll(async () => {
  const root = new TempFolder();
  try {
    analysis = await analyze(root.project({ "package.json": '{"name":"p"}', "src/a.ts": 'export const a = () => fetch("/a");' }, "unrelated"));
  } finally {
    // The analysis is a value: the folder is not read again.
    root.remove();
  }
});
