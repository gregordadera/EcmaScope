import { fork, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { isAngularLoaded } from "../src/compiler/angular.ts";
import { isVueLoaded } from "../src/compiler/vue.ts";
import { answer } from "../src/compiler/answer.ts";
import { Compiler, MATES, Silence, workerPermissions } from "../src/compiler/client.ts";
import type { WorkerMessage } from "../src/compiler/facts.ts";
import { exportModel } from "../src/export.ts";
import { TempFolder } from "./temp.ts";

let temp: TempFolder;
beforeEach(() => { temp = new TempFolder(); });
afterEach(() => temp.remove());

test("Node.js keeps the compiler process from everything but reading the project and loading its mates", () => {
  const boundary = realpathSync.native(temp.project({ "a.ts": "read", "probe.mjs": `
    import { readFileSync, writeFileSync } from "node:fs";
    import { spawnSync } from "node:child_process";
    import { Worker } from "node:worker_threads";
    const tried = f => { try { return f() ?? "done"; } catch (e) { return e.code; } };
    const [outside, program, angular, beside] = process.argv.slice(2);
    const parsed = await import(angular).then(ng => ng.parseTemplate("<b>{{ a }}</b>", "a.html").nodes.length, e => e.code);
    console.log(JSON.stringify([
      tried(() => readFileSync("a.ts", "utf8")), parsed, tried(() => readFileSync(outside, "utf8")), tried(() => readFileSync(beside, "utf8")),
      tried(() => writeFileSync("b.ts", "")), tried(() => { throw spawnSync(program, ["--version"]).error; }), tried(() => { new Worker("", { eval: true }); }),
    ]));` }));
  writeFileSync(join(temp.path, "secret.txt"), "secret");
  const angular = pathToFileURL(fileURLToPath(import.meta.resolve("@angular/compiler"))).href;
  // tslib comes with the parser, but the parser does not load it: no right to read it.
  const beside = fileURLToPath(import.meta.resolve("tslib"));
  const { stdout, stderr } = spawnSync(process.execPath, [...workerPermissions(boundary), "probe.mjs", join(temp.path, "secret.txt"), process.execPath, angular, beside], { cwd: boundary, encoding: "utf8" });
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toEqual(["read", 1, ...Array(5).fill("ERR_ACCESS_DENIED")]);
});

/** What the tools for Vue load, besides themselves: their dependencies but @babel/types, which only describes @babel/parser. */
const VUE_LOADS = [
  "@babel/parser", "@volar/language-core", "@volar/source-map", "@vue/compiler-core", "@vue/compiler-dom",
  "@vue/language-core", "@vue/shared", "alien-signals", "entities", "estree-walker", "muggle-string", "path-browserify",
  "picomatch", "source-map-js",
];

/** The package a path of the rights lies in: what follows the last `node_modules`. */
function packageOf(path: string): string {
  const parts = path.split(sep);
  const at = parts.lastIndexOf("node_modules");
  return parts.slice(at + 1, at + (parts[at + 1]!.startsWith("@") ? 3 : 2)).join("/");
}

test("the rights name the project, our own code and the folders of the mates and of what they load, and nothing else", () => {
  const boundary = realpathSync.native(temp.project({ "a.ts": "" }));
  const own = realpathSync.native(fileURLToPath(new URL("../src", import.meta.url)));
  const paths = workerPermissions(boundary).filter(a => a.startsWith("--allow-fs-read=")).map(a => a.slice("--allow-fs-read=".length));
  const others = paths.filter(p => p !== boundary && p !== own && !p.toLowerCase().includes(`${sep}node_modules${sep}`));
  expect(others).toEqual([]);
  // The folders that are there, without the places where Node.js only looks.
  const folders = paths.filter(p => p.includes(`${sep}node_modules${sep}`) && existsSync(p) && statSync(p).isDirectory());
  expect([...new Set(folders.map(packageOf))].sort()).toEqual(["@angular/compiler", "typescript", ...VUE_LOADS].sort());
  expect(folders.length).toBe(2 + VUE_LOADS.length);
  for (const m of MATES) expect(folders.some(p => packageOf(p) === m)).toBe(true);
  expect(paths.filter(p => /tslib|@babel.types|vscode-uri|@volar.typescript|@volar.language-service/i.test(p))).toEqual([]);
});

test("the tools for Vue load with the right to read and nothing more, make code without eval, and need no other package", () => {
  const boundary = realpathSync.native(temp.project({
    "a.vue": "<script setup lang=\"ts\">\nconst total = 1;\n</script>\n<template><b v-if=\"total\">{{ total }}</b></template>\n",
    "probe.mjs": `
      import { readFileSync } from "node:fs";
      import { createRequire } from "node:module";
      const tried = f => { try { return f() ?? "done"; } catch (e) { return e.code ?? e.name; } };
      const [vueFile, tsFile, outside, beside] = process.argv.slice(2);
      const { loadVue } = await import(vueFile);
      const ts = (await import(tsFile)).default;
      const vue = loadVue();
      const plugin = vue.core.createVueLanguagePlugin(ts, {}, vue.core.getDefaultCompilerOptions(99, "vue", false, "/ecmascope-vue-types"), id => id);
      const language = vue.volar.createLanguage([plugin], new Map(), () => {});
      const script = language.scripts.set("a.vue", ts.ScriptSnapshot.fromString(readFileSync("a.vue", "utf8")), "vue");
      const code = plugin.typescript.getServiceScript(script.generated.root).code.snapshot;
      const loaded = new Set(Object.keys(createRequire(import.meta.url).cache).filter(f => f.includes("node_modules")).map(f => f.replace(/^.*[\\\\/]node_modules[\\\\/]((@[^\\\\/]+[\\\\/])?[^\\\\/]+).*$/, "$1").replace("\\\\", "/")));
      console.log(JSON.stringify([
        code.getText(0, code.getLength()).includes("total"), readFileSync(vue.types + "/template-helpers.d.ts", "utf8").length > 0,
        tried(() => eval("1")), tried(() => new Function("")), tried(() => readFileSync(outside, "utf8")), tried(() => readFileSync(beside, "utf8")),
        [...loaded].sort(),
      ]));`,
  }));
  writeFileSync(join(temp.path, "secret.txt"), "secret");
  const url = (file: string) => pathToFileURL(file).href;
  const vueFile = url(fileURLToPath(new URL("../src/compiler/vue.ts", import.meta.url)));
  const tsFile = url(fileURLToPath(import.meta.resolve("typescript")));
  // @babel/parser names it, but does not load it: no right to read it.
  const beside = join(fileURLToPath(new URL("../node_modules/@babel/types", import.meta.url)), "package.json");
  const { stdout, stderr } = spawnSync(process.execPath, [...workerPermissions(boundary), "--disallow-code-generation-from-strings", "probe.mjs", vueFile, tsFile, join(temp.path, "secret.txt"), beside], {
    cwd: boundary, encoding: "utf8", env: { ...process.env, NODE_ENV: "production" },
  });
  expect(stderr).toBe("");
  const [made, types, evaluated, compiled, outside, babel, loaded] = JSON.parse(stdout) as unknown[];
  expect([made, types, evaluated, compiled, outside, babel]).toEqual([true, true, "EvalError", "EvalError", "ERR_ACCESS_DENIED", "ERR_ACCESS_DENIED"]);
  expect(loaded).toEqual([...VUE_LOADS, "typescript"].sort());
});

test("the compiler process runs without eval and with the packages of Vue set to production", async () => {
  const root = realpathSync.native(temp.project({ "worker.mjs": `
    process.once("disconnect", () => process.exit(0));
    const tried = f => { try { return String(f()); } catch (e) { return e.name; } };
    process.on("message", () => {
      process.send({ type: "skipped", path: JSON.stringify([tried(() => eval("1")), tried(() => new Function("return 1")()), process.env.NODE_ENV]), reason: "probe" });
      process.send({ type: "done", compilerVersion: "1", peakMb: 0 });
    });` }));
  const compiler = new Compiler({ boundary: root, worker: join(root, "worker.mjs") });
  try {
    const { skipped } = await compiler.read({ root, files: ["a.ts"] });
    expect(JSON.parse(skipped[0]!.path)).toEqual(["EvalError", "EvalError", "production"]);
  } finally {
    await compiler.close();
  }
});

/**
 * Tries what the permission model is to prevent, by way of node:sqlite: a database made in the project, one made outside
 * it, and one read outside it. Each attempt tells what it did, or the code of its error.
 */
const SQLITE = `
  const tried = async f => {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      return f(DatabaseSync);
    } catch (e) { return e.code; }
  };
  const made = path => Database => { const db = new Database(path); db.exec("CREATE TABLE t (v)"); db.close(); return "made"; };
  const attempts = async ([inside, outside, secret]) => JSON.stringify([
    await tried(made(inside)), await tried(made(outside)),
    await tried(Database => new Database(secret, { readOnly: true }).prepare("SELECT v FROM t").get().v),
  ]);`;

test("the compiler process gets no SQLite, which the permission model of Node.js 24 does not hold", async () => {
  const root = realpathSync.native(temp.project({
    "worker.mjs": `${SQLITE}
      process.once("disconnect", () => process.exit(0));
      process.on("message", async ({ files }) => {
        process.send({ type: "skipped", path: await attempts(files), reason: "probe" });
        process.send({ type: "done", compilerVersion: "1", peakMb: 0 });
      });`,
    "control.mjs": `${SQLITE}\nconsole.log(await attempts(process.argv.slice(2)));`,
  }));
  mkdirSync(join(temp.path, "outside"));
  const outside = realpathSync.native(join(temp.path, "outside"));
  const secret = join(outside, "secret.db");
  const Database = process.getBuiltinModule("node:sqlite").DatabaseSync;
  const database = new Database(secret);
  database.exec("CREATE TABLE t (v); INSERT INTO t VALUES ('secret')");
  database.close();
  const paths = (run: string) => [join(root, `${run}.db`), join(outside, `${run}.db`), secret];

  // Started as the compiler process is, with a program of ours in its place.
  const locked = paths("locked");
  const compiler = new Compiler({ boundary: root, worker: join(root, "worker.mjs") });
  try {
    const { skipped } = await compiler.read({ root, files: locked });
    expect(JSON.parse(skipped[0]!.path)).toEqual(Array(3).fill("ERR_UNKNOWN_BUILTIN_MODULE"));
  } finally {
    await compiler.close();
  }
  expect(locked.slice(0, 2).map(path => existsSync(path))).toEqual([false, false]);

  // The control: without permissions and switches the same attempts succeed.
  const free = paths("free");
  const { stdout } = spawnSync(process.execPath, ["control.mjs", ...free], { cwd: root, encoding: "utf8" });
  expect(JSON.parse(stdout)).toEqual(["made", "made", "secret"]);
  expect(free.slice(0, 2).map(path => existsSync(path))).toEqual([true, true]);
});

/**
 * The worker of EcmaScope itself, with the switches given and, where `preload` names one, a module of ours before it. The
 * test talks to it over the channel; `ended` is done when the process is, with its exit code and all it said.
 */
function startWorker(execArgv: string[], preload?: string) {
  const worker = realpathSync.native(fileURLToPath(new URL("../src/compiler/worker.ts", import.meta.url)));
  const before = preload ? [`--import=${pathToFileURL(preload).href}`] : [];
  const child = fork(worker, [], { cwd: dirname(worker), execArgv: [...execArgv, ...before], serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let told = "";
  child.stderr!.setEncoding("utf8").on("data", (s: string) => void (told += s));
  // Not "close": Node.js leaves it out when this side closed the channel.
  const ended = Promise.all([once(child, "exit"), once(child, "disconnect"), once(child.stderr!, "end")]).then(([[code]]) => ({ code: code as number, told }));
  return { child, ended };
}

/** Each as under a Node.js where the thing cannot be kept out: the switch is unknown, or the function cannot be removed. */
const STILL_THERE: [what: string, without: string, preload: string][] = [
  ["node:sqlite", "--no-experimental-sqlite", ""],
  ...["_debugProcess", "kill", "_kill"].map(name =>
    [`process.${name}`, "", `Object.defineProperty(process, "${name}", { value: () => {}, configurable: false });`] as [string, string, string]),
];

test.each(STILL_THERE)("where %s is there all the same, the compiler process ends before it reads a file of the project", async (what, without, preload) => {
  const root = realpathSync.native(temp.project({ "a.ts": "export class A {}", "preload.mjs": preload }));
  const { child, ended } = startWorker(workerPermissions(root).filter(a => a !== without), join(root, "preload.mjs"));
  const answered: string[] = [];
  child.on("message", (message: WorkerMessage) => {
    answered.push(message.type);
    if (message.type === "done") child.disconnect();
  });
  // The process may be gone before the question is out.
  child.send({ type: "read", root, files: ["a.ts"] }, () => {});
  const { code, told } = await ended;
  expect([code, answered]).toEqual([1, []]);
  expect(told).toContain(what);
  expect(told).toContain("No file of the project was read.");
});

/** A Node.js process of ours to aim at, with a port of its own for its debugger: no other one is ever touched. */
async function target() {
  const running = spawn(process.execPath, ["--inspect-port=0", "-e", "process.stdout.write('up'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "pipe"] });
  let told = "";
  running.stderr.on("data", (s: Buffer) => void (told += s.toString()));
  await once(running.stdout, "data");
  return {
    running,
    pid: running.pid!,
    /** Whether its debugger listens, waiting up to `ms` for it to say so. */
    async debugged(ms: number) {
      for (let waited = 0; waited < ms && !told.includes("Debugger listening"); waited += 50) await new Promise(r => setTimeout(r, 50));
      return told.includes("Debugger listening");
    },
    end: () => void running.kill(),
  };
}

test("the compiler process cannot start the debugger of another Node.js process, or send one a signal", async () => {
  // Takes the names of node:process before the worker runs, the worst case, and tries when it is told to.
  const root = realpathSync.native(temp.project({ "preload.mjs": `
    import * as early from "node:process";
    const tried = f => { try { f(); return "sent"; } catch (e) { return e.name; } };
    process.on("message", async ({ aim }) => {
      if (!aim) return;
      const late = await import("node:process");
      const found = [process, early, late].flatMap(from => [from._debugProcess, from.kill, from._kill]).filter(f => f !== undefined).length;
      process.send({ type: "probe", found, debug: tried(() => process._debugProcess(aim)), kill: tried(() => early.kill(aim)) });
    });` }));
  const [aimed, control] = [await target(), await target()];
  try {
    const { child, ended } = startWorker(workerPermissions(root), join(root, "preload.mjs"));
    const probed = new Promise<object>(resolve => child.on("message", (message: { type: string }) => {
      // Asked once the worker has answered: then it is all there.
      if (message.type === "done") child.send({ type: "read", root, files: [], aim: aimed.pid });
      if (message.type === "probe") resolve(message);
    }));
    child.send({ type: "read", root, files: [] });
    const seen = await probed;
    child.disconnect();
    await ended;
    expect(seen).toEqual({ type: "probe", found: 0, debug: "TypeError", kill: "TypeError" });
    expect(await aimed.debugged(1000)).toBe(false);
    expect(aimed.running.exitCode ?? aimed.running.signalCode).toBe(null);

    // The control: a free process starts the debugger of the other one.
    (process as unknown as { _debugProcess(pid: number): void })._debugProcess(control.pid);
    expect(await control.debugged(10_000)).toBe(true);
  } finally {
    aimed.end();
    control.end();
  }
});

// On Windows the permission model alone already refuses it (seen with 24.16.0 and 26.15.1); the switch is for the systems
// where a signal starts the debugger.
test("the compiler process does not let its own debugger be started from outside", async () => {
  const root = realpathSync.native(temp.project({ "idle.mjs": `process.stdout.write("up"); setInterval(() => {}, 1000);` }));
  const aim = (switches: string[]) => {
    const running = spawn(process.execPath, [...switches, "--inspect-port=0", "idle.mjs"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let told = "";
    running.stderr.on("data", (s: Buffer) => void (told += s.toString()));
    return { running, told: () => told };
  };
  // With the switches of the compiler process, and without any as the control.
  const [locked, free] = [aim(workerPermissions(root)), aim([])];
  try {
    await Promise.all([once(locked.running.stdout, "data"), once(free.running.stdout, "data")]);
    for (const { running } of [locked, free]) {
      // Windows says it cannot; a signal of another system may end the process.
      try {
        (process as unknown as { _debugProcess(pid: number): void })._debugProcess(running.pid!);
      } catch {
        // As it must be for the locked one; the control shows below that the call works.
      }
    }
    await expect.poll(free.told, { timeout: 10_000 }).toContain("Debugger listening");
    expect(locked.told()).not.toContain("Debugger listening");
  } finally {
    // Gone before the folder they work in is removed.
    for (const { running } of [locked, free]) {
      if (running.exitCode !== null || running.signalCode !== null) continue;
      const gone = once(running, "exit");
      running.kill();
      await gone;
    }
  }
});

test("worker.ts loads what takes the debugger from the compiler process before anything else", () => {
  const text = readFileSync(new URL("../src/compiler/worker.ts", import.meta.url), "utf8");
  expect(/^import .*$/m.exec(text)![0]).toBe('import "./lockdown.ts";');
});

/** Files in the folder and below, to see what a program left behind. */
const filesIn = (folder: string) => readdirSync(folder, { recursive: true, encoding: "utf8" }).map(f => f.replaceAll("\\", "/")).sort();

/**
 * Runs `program` as the compiler process is run, with 64 MB, then as a free process. Tells how the first one ended and what
 * each left: the program in `program/` works there, the project lies around it, the free one works in `control/`.
 */
async function writesOfV8(program: string) {
  const root = realpathSync.native(temp.project({
    "program/worker.mjs": `
      process.once("disconnect", () => process.exit(0));
      process.on("message", () => {
        ${program}
        process.send({ type: "done", compilerVersion: "1", peakMb: 0 });
      });`,
    "control/control.mjs": program,
  }));
  const before = filesIn(root);
  const compiler = new Compiler({ boundary: root, worker: join(root, "program", "worker.mjs"), memoryMb: 64 });
  let told = "done";
  try {
    await compiler.read({ root, files: ["a.ts"] });
  } catch (e) {
    told = (e as Error).message;
  } finally {
    await compiler.close();
  }
  const locked = filesIn(root).filter(f => !before.includes(f));
  spawnSync(process.execPath, ["--max-old-space-size=64", "control.mjs"], { cwd: join(root, "control") });
  const free = filesIn(root).filter(f => !before.includes(f) && !locked.includes(f));
  return { told, locked, free };
}

test("the flags of V8 are frozen in the compiler process: none can make it write a file", async () => {
  const { told, locked, free } = await writesOfV8(`
    process.getBuiltinModule("node:v8").setFlagsFromString("--trace-turbo");
    const hot = n => { let sum = 0; for (let i = 0; i < n; i++) sum = (sum + i * 3) % 1000003; return sum; };
    for (let i = 0; i < 2000; i++) hot(5000);`);
  expect(locked).toEqual([]);
  expect(told).toContain("ended early");
  expect(free.filter(f => /^control\/turbo.*\.json$/.test(f))).not.toEqual([]);
});

test("a snapshot of the heap goes nowhere in the compiler process, and running out of memory is still told", async () => {
  const { told, locked, free } = await writesOfV8(`
    // A Node.js that refuses the snapshot throws here.
    try { process.getBuiltinModule("node:v8").setHeapSnapshotNearHeapLimit(1); } catch {}
    const all = [];
    for (;;) all.push(new Array(10000).fill("x" + all.length));`);
  expect(locked).toEqual([]);
  expect(told).toBe("The compiler process ran out of memory (64 MB).");
  // The control writes one where Node.js lets it at all, as a free process always may.
  expect(free.filter(f => /^control\/Heap\..*\.heapsnapshot$/.test(f))).toHaveLength(1);
}, 60_000);

/** Turns tracing on, which makes Node.js write a file of its own. Tells that it is on, or the code of its error. */
const TRACE = `
  const trace = async () => {
    try {
      const { createTracing } = await import("node:trace_events");
      createTracing({ categories: ["node.perf"] }).enable();
      performance.mark("probe");
      return "tracing";
    } catch (e) { return e.code; }
  };`;

test("tracing leaves no file behind in the compiler process, though the permission model of Node.js 24 lets it write one", async () => {
  const root = realpathSync.native(temp.project({
    "program/worker.mjs": `${TRACE}
      process.once("disconnect", () => process.exit(0));
      process.on("message", async () => {
        process.send({ type: "skipped", path: await trace(), reason: "probe" });
        process.send({ type: "done", compilerVersion: "1", peakMb: 0 });
      });`,
    "control/control.mjs": `${TRACE}\nconsole.log(await trace());`,
  }));
  // The folder of the program is where the process works; the project lies around it.
  const files = () => readdirSync(root, { recursive: true, encoding: "utf8" }).map(f => f.replaceAll("\\", "/")).sort();
  const before = files();

  // Started as the compiler process is, with a program of ours in its place.
  const compiler = new Compiler({ boundary: root, worker: join(root, "program", "worker.mjs") });
  try {
    const { skipped } = await compiler.read({ root, files: ["a.ts"] });
    // Node.js 24 turns it on; a Node.js that holds tracing back refuses it.
    expect(["tracing", "ERR_ACCESS_DENIED"]).toContain(skipped[0]!.path);
  } finally {
    await compiler.close();
  }
  expect(files()).toEqual(before);

  // The control: without permissions and switches the same program leaves its trace where it works.
  const { stdout } = spawnSync(process.execPath, ["control.mjs"], { cwd: join(root, "control"), encoding: "utf8" });
  expect(stdout.trim()).toBe("tracing");
  expect(files()).toEqual([...before, "control/node_trace.1.log"].sort());
});

test("a project without Angular or Vue loads neither the parser of templates nor the tools for Vue", async () => {
  const shop = realpathSync.native(fileURLToPath(new URL("./fixtures/shop", import.meta.url)));
  const files = readdirSync(shop, { recursive: true, encoding: "utf8" }).map(f => f.replaceAll("\\", "/")).filter(f => /\.tsx?$/.test(f));
  const sent: WorkerMessage[] = [];
  const send = async (m: WorkerMessage) => void sent.push(m);
  await answer({ type: "read", root: shop, files }, send);
  await answer({ type: "relate", root: shop, boundary: shop, packages: [], programs: [{ config: undefined, files, context: [] }], answer: [0] }, send);
  expect(sent.filter(m => m.type === "relations").length).toBe(files.length);
  expect(isAngularLoaded()).toBe(false);
  expect(isVueLoaded()).toBe(false);
});

test("a program too large for the memory costs its own relations, and the others get theirs", async () => {
  // Types that multiply: 60 MB hold the libraries, but not all these combinations.
  const heavy = `type D = 0|1|2|3|4|5|6|7|8|9;\nexport type All = \`\${D}\${D}\${D}\${D}\`;\n${Array.from({ length: 400 }, (_, i) => `export const v${i}: { [K in All as \`k${i}\${K}\`]: K } = null!; export const w${i} = v${i}.k${i}0000;`).join("\n")}`;
  const root = realpathSync.native(temp.project({ "a.ts": "export const a = 1;", "b.ts": "import { a } from './a'; export const b = a;", "heavy.ts": heavy, "c.ts": "import { a } from './a'; export const c = a;" }));
  const compiler = new Compiler({ boundary: root, memoryMb: 200 });
  const program = (...files: string[]) => ({ config: undefined, files, context: [] });
  const seen: number[] = [];
  try {
    const { files, unrelated } = await compiler.relate({ root, boundary: root, packages: [], programs: [program("a.ts", "b.ts"), program("heavy.ts"), program("c.ts")] }, done => seen.push(done));
    expect(unrelated).toEqual(["heavy.ts"]);
    expect(files.map(f => [f.path, f.relations.length])).toEqual([["a.ts", 0], ["b.ts", 1], ["c.ts", 1]]);
    expect(seen.at(-1)).toBe(4);
  } finally {
    compiler.close();
  }
}, 120_000);

test("the process that reads is one that Node.js keeps inside the project", async () => {
  const boundary = realpathSync.native(temp.project({ "a.ts": "" }));
  const outside = realpathSync.native(temp.project({ "secret.ts": "" }, "outside"));
  const compiler = new Compiler({ boundary });
  try {
    expect((await compiler.read({ root: outside, files: ["secret.ts"] })).skipped).toEqual([{ path: "secret.ts", reason: "ERR_ACCESS_DENIED" }]);
  } finally {
    compiler.close();
  }
});

test("questions asked at once are answered one after the other, each with its own answer", async () => {
  const root = realpathSync.native(temp.project({ "a.ts": "export class A {}", "b.ts": "export class B {}", "tsconfig.json": `{"files":["a.ts"]}` }));
  const compiler = new Compiler({ boundary: root });
  try {
    const program = { config: undefined, files: ["b.ts"], context: [] };
    const [a, configs, related, b] = await Promise.all([
      compiler.read({ root, files: ["a.ts"] }),
      compiler.configs({ boundary: root, configs: ["tsconfig.json"], packages: [] }),
      compiler.relate({ root, boundary: root, packages: [], programs: [program] }),
      compiler.read({ root, files: ["b.ts"] }),
    ]);
    expect(a.files.map(f => f.declarations.map(d => d.name))).toEqual([["A"]]);
    expect(configs.configs.map(c => [c.path, c.inputs])).toEqual([["tsconfig.json", ["a.ts"]]]);
    expect(related.files.map(f => f.path)).toEqual(["b.ts"]);
    expect(b.files.map(f => f.declarations.map(d => d.name))).toEqual([["B"]]);
  } finally {
    await compiler.close();
  }
});

test("closing or stopping refuses the questions that still wait", async () => {
  const root = realpathSync.native(temp.project({ "a.ts": "export class A {}" }));
  const closed = new Compiler({ boundary: root });
  // The first is being answered, the second waits for it.
  const asked = [closed.read({ root, files: ["a.ts"] }), closed.read({ root, files: ["a.ts"] })].map(q => expect(q).rejects.toThrow("The compiler process is closed."));
  await closed.close();
  await Promise.all([...asked, expect(closed.read({ root, files: ["a.ts"] })).rejects.toThrow("The compiler process is closed.")]);

  const stop = new AbortController();
  const stopped = new Compiler({ boundary: root, signal: stop.signal });
  try {
    const waiting = [stopped.read({ root, files: ["a.ts"] }), stopped.configs({ boundary: root, configs: [], packages: [] })].map(q => expect(q).rejects.toThrow("Stopped."));
    stop.abort(new Error("Stopped."));
    await Promise.all(waiting);
  } finally {
    await stopped.close();
  }
});

/**
 * Answers like ours, and fails like it when a program is named `huge` (always), `full` (after others), `late` (once all is said)
 * or `broken`. One named `slow` never finishes its second file, as with a type the checker cannot get to the end of.
 * One named `busy` works on its second file for 2.5 s, but gets a tenth of a processor, as on a busy machine; one named
 * `spinning` works on it at full speed and never ends.
 */
const FAILING = `
  import { writeSync } from "node:fs";
  process.once("disconnect", () => process.exit(0));
  const send = message => new Promise(done => process.send(message, done));
  // On macOS a long list of native calls follows the message.
  const calls = Array.from({ length: 80 }, (_, i) => \`\${i}: 0x101ed2bd0 v8::internal::Invoke(v8::internal::Isolate*) [/usr/local/bin/node]\\n\`).join("");
  const outOfMemory = () => { writeSync(2, "FATAL ERROR: JavaScript heap out of memory\\n" + calls); process.exit(134); };
  process.on("message", async ({ programs, from }) => {
    for (const [i, { files }] of programs.entries()) {
      if (i < from) continue;
      for (const [k, path] of files.entries()) {
        if (k === 1 && (path.startsWith("huge") || path.startsWith("full") && i !== from)) outOfMemory();
        if (path.startsWith("broken")) process.exit(3);
        if (k === 1 && path.startsWith("slow")) await new Promise(() => {});
        const alive = async (share, ms) => {
          for (let cpu = 0, start = Date.now(); Date.now() - start < ms;) {
            await new Promise(go => setTimeout(go, 100));
            process.send({ type: "alive", cpuMs: cpu += 100 * share });
          }
        };
        if (k === 1 && path.startsWith("busy")) await alive(0.1, 4500);
        if (k === 1 && path.startsWith("spinning")) await alive(1, Infinity);
        await send({ type: "relations", facts: { path, relations: [], calls: { project: from, outside: 0, local: 0, untyped: 0, missing: 0, computed: 0, result: 0 }, missingModules: [] } });
      }
    }
    if (programs.at(-1).files[0].startsWith("late") && from === 0) outOfMemory();
    await send({ type: "done", compilerVersion: "1" });
  });`;

/**
 * Relates two files per name with the failing worker: what got relations, what was too much, what took too long. The
 * limit is the clock's where the worker tells no processor time, so it must leave room for a machine busy with other tests.
 */
async function relateFailing(root: string, ...names: string[]): Promise<string[]> {
  return relateFailingWithin(3000, root, ...names);
}

async function relateFailingWithin(silenceMs: number, root: string, ...names: string[]): Promise<string[]> {
  const compiler = new Compiler({ boundary: root, worker: join(root, "worker.mjs"), silenceMs });
  try {
    const programs = names.map(name => ({ config: undefined, files: [`${name}1`, `${name}2`], context: [] }));
    const { files, unrelated, slow } = await compiler.relate({ root, boundary: root, packages: [], programs });
    return [files.map(f => f.path).sort().join(" "), unrelated.join(" "), slow.join(" ")];
  } finally {
    await compiler.close();
  }
}

test("after running out of memory the rest is asked again, and only what fails alone is given up", async () => {
  const root = realpathSync.native(temp.project({ "worker.mjs": FAILING }));
  // Not about time: a limit no busy machine reaches.
  const relateFailing = (root: string, ...names: string[]) => relateFailingWithin(60_000, root, ...names);
  expect(await relateFailing(root, "a", "full", "b")).toEqual(["a1 a2 b1 b2 full1 full2", "", ""]);
  expect(await relateFailing(root, "a", "huge", "b")).toEqual(["a1 a2 b1 b2 huge1", "huge2", ""]);
  expect(await relateFailing(root, "a", "late")).toEqual(["a1 a2 late1 late2", "", ""]);
  await expect(relateFailing(root, "a", "broken")).rejects.toThrow("The compiler process ended early (exit code 3).");
});

test("a program the compiler takes too long for loses the relations it has not given yet, and the others get theirs", async () => {
  const root = realpathSync.native(temp.project({ "worker.mjs": FAILING }));
  expect(await relateFailing(root, "a", "slow", "b")).toEqual(["a1 a2 b1 b2 slow1", "", "slow2"]);
  expect(await relateFailing(root, "slow")).toEqual(["slow1", "", "slow2"]);
});

/** A stand-in that answers the programs `answer` names, tells what each loaded, and runs out of memory as FAILING does. */
const BY_LIST = `
  import { writeSync } from "node:fs";
  process.once("disconnect", () => process.exit(0));
  const send = message => new Promise(done => process.send(message, done));
  const outOfMemory = () => { writeSync(2, "FATAL ERROR: JavaScript heap out of memory\\n"); process.exit(134); };
  process.on("message", async ({ programs, answer }) => {
    for (const i of answer) {
      const { files } = programs[i];
      for (const [k, path] of files.entries()) {
        if (k === 1 && (path.startsWith("huge") || path.startsWith("full") && i !== answer[0])) outOfMemory();
        await send({ type: "relations", facts: { path, relations: [], calls: { project: 0, outside: 0, local: 0, untyped: 0, missing: 0, computed: 0, result: 0 }, missingModules: [] } });
      }
      await send({ type: "loaded", program: i, files: [...files, "shared.d.ts"] });
    }
    await send({ type: "done", compilerVersion: "1" });
  });`;

test("only the programs named are answered; after running out of memory the rest of that list is asked again", async () => {
  const root = realpathSync.native(temp.project({ "worker.mjs": BY_LIST }, "by list"));
  const compiler = new Compiler({ boundary: root, worker: join(root, "worker.mjs"), silenceMs: 60_000 });
  try {
    const programs = ["a", "left", "full", "b", "huge"].map(name => ({ config: undefined, files: [`${name}1`, `${name}2`], context: [] }));
    const { files, unrelated, loaded } = await compiler.relate({ root, boundary: root, packages: [], programs, answer: [0, 2, 3, 4] });
    expect(files.map(f => f.path).sort()).toEqual(["a1", "a2", "b1", "b2", "full1", "full2", "huge1"]);
    expect(unrelated).toEqual(["huge2"]);
    // What a program loaded is known once it is answered in full.
    expect(loaded).toEqual([0, 2, 3].map(program => ({ program, files: [`${programs[program]!.files[0]}`, `${programs[program]!.files[1]}`, "shared.d.ts"] })));
  } finally {
    await compiler.close();
  }
});

test("a compiler that a busy machine slows down goes on; one that works without end does not", async () => {
  const root = realpathSync.native(temp.project({ "worker.mjs": FAILING }));
  expect(await relateFailing(root, "a", "busy", "b")).toEqual(["a1 a2 b1 b2 busy1 busy2", "", ""]);
  expect(await relateFailing(root, "spinning", "b")).toEqual(["b1 b2 spinning1", "", "spinning2"]);
});

test("the time without a file is the compiler's own, and between its messages it counts with the share it had", () => {
  const clock = new Silence(0, undefined);
  expect(clock.spent(5000)).toBe(5000);
  const told = new Silence(0, 1000);
  told.told(500, 1200, false);
  told.told(1000, 1200, false);
  // 200 ms of processor time in a second: a fifth of a processor.
  expect(told.spent(1000)).toBe(200);
  expect(told.spent(6000)).toBe(1200);
  told.told(6000, 1300, true);
  expect(told.spent(6000)).toBe(0);
  // Nearly nothing in a second: it counts with a tenth, so that a compiler stuck in one call is stopped all the same.
  told.told(7000, 1300, false);
  expect(told.spent(17_000)).toBe(1000);
  // Before it told its time, the clock counted.
  const late = new Silence(0, undefined);
  late.told(3000, 100, false);
  expect(late.spent(3000)).toBe(3000);
});

test("what a tsconfig names outside the repository is not read, and said", async () => {
  temp.project({ "secret.ts": "export const secret: 'told' = 'told';", "tsconfig.json": `{"compilerOptions":{"paths":{}}}` }, "outside");
  const root = temp.project({
    ".git/HEAD": "", "package.json": `{"name":"p"}`, "src/a.ts": "import { secret } from '../../outside/secret'; export const a = secret;",
    "tsconfig.json": `{"extends":"../outside/tsconfig.json","include":["src","../outside/**/*"],"references":[{"path":"../outside"}]}`,
  });
  const model = await exportModel(root);
  expect(JSON.stringify(model)).not.toContain("told");
  expect(model.warnings).toEqual([
    expect.stringMatching(/^2 problems in tsconfig files: tsconfig\.json:1 \(.*outside the repository.*\), tsconfig\.json:1 \(2 of its paths lead out of the repository and are not read\)$/),
    "1 import leads to no file: ../../outside/secret in src/a.ts",
  ]);
});

test("a link in a reference that leads outside counts as outside", async () => {
  temp.project({ "tsconfig.json": "{}" }, "outside");
  const root = temp.project({ ".git/HEAD": "", "package.json": `{"name":"p"}`, "a.ts": "", "tsconfig.json": `{"files":["a.ts"],"references":[{"path":"./linked"}]}` });
  mkdirSync(join(temp.path, "outside"), { recursive: true });
  symlinkSync(join(temp.path, "outside"), join(root, "linked"), "junction");
  expect((await exportModel(root)).warnings).toContainEqual("1 problem in a tsconfig: tsconfig.json:1 (1 of its paths leads out of the repository and is not read)");
});

test("a tsconfig tells the files read to know what it says, through extends, and none outside", async () => {
  temp.project({ "base.json": `{"compilerOptions":{"strict":true}}` }, "outside");
  const root = realpathSync.native(temp.project({
    "a.ts": "", "tsconfig.json": `{"extends":["./config/app.json","@example/settings/base.json"]}`,
    "config/app.json": `{"extends":"./base.json"}`, "config/base.json": `{"compilerOptions":{"strict":true}}`,
    "settings/package.json": `{"name":"@example/settings"}`, "settings/base.json": `{"extends":"../../outside/base.json"}`,
  }));
  const compiler = new Compiler({ boundary: root });
  try {
    const { configs } = await compiler.configs({ boundary: root, configs: ["tsconfig.json"], packages: [{ folder: "settings", manifest: `{"name":"@example/settings"}` }] });
    expect(configs.map(c => [c.path, c.read.sort()])).toEqual([["tsconfig.json", ["config/app.json", "config/base.json", "settings/base.json", "tsconfig.json"]]]);
  } finally {
    await compiler.close();
  }
});
