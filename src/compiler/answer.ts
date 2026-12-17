import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import ts from "typescript";
import { isMinifiedName, isPlainJavaScript, isVue } from "../files.ts";
import { templateParser } from "./angular.ts";
import { CompanionReader } from "./companions.ts";
import { readConfigs } from "./configs.ts";
import { decode } from "./decode.ts";
import { Disk } from "./disk.ts";
import type { ReadRequest, RelateRequest, Request, WorkerMessage } from "./facts.ts";
import { Programs } from "./programs.ts";
import { readFile, readVueFile } from "./read.ts";
import { Relator } from "./relations.ts";
import { TemplateRelations } from "./templates.ts";
import { readSfc } from "./vue.ts";
import { ordinal } from "../text.ts";

/** Sends one message of an answer and resolves once it is out. */
export type Send = (message: WorkerMessage) => Promise<void>;

/** Answers one request with messages; the process around it (worker.ts) sends them on and says when it is done. */
export async function answer(request: Request, send: Send): Promise<void> {
  if (request.type === "configs") await send({ type: "configs", facts: readConfigs(request) });
  else if (request.type === "relate") await relate(request, send);
  else {
    // Made at the first file that names Angular.
    let disk: Disk | undefined;
    const diskOf = () => (disk ??= new Disk(request.root));
    for (const path of request.files) await send(await readOne(request, diskOf, path));
  }
}

async function relate(request: RelateRequest, send: Send): Promise<void> {
  const programs = new Programs(request);
  const canonical = (path: string) => (ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase());
  const paths = new Map(request.programs.flatMap(p => p.files).map(path => [canonical(programs.absolute(path)), path]));
  const entries = new Set(request.packages.flatMap(p => programs.sources.entries(programs.absolute(p.folder))).map(canonical));
  // Only a project with components loads the parser of templates.
  let disk: Disk | undefined;
  const templates = request.angular?.length ? new TemplateRelations(await templateParser(), request.angular, () => (disk ??= new Disk(request.root)), request.root) : undefined;
  for (const index of request.answer) {
    const { config, files, context } = request.programs[index]!;
    const start = performance.now();
    let relator: Relator, program: ts.Program;
    try {
      program = programs.create([...files, ...context].map(path => programs.absolute(path)), config);
      relator = new Relator(program, file => paths.get(canonical(file.fileName)), templates, programs.vue);
    } catch {
      await send({ type: "unrelated", paths: files });
      continue;
    }
    for (const path of files) {
      const name = programs.absolute(path);
      const messages: WorkerMessage[] = [];
      try {
        messages.push({ type: "relations", facts: { ...relator.relations(name, path), missingModules: [...programs.missing.get(name) ?? []].filter(m => !relator.describes(m) && relator.names(name, m)) } });
        if (entries.has(canonical(name))) messages.push({ type: "exported", path, places: relator.exported(name) });
      } catch {
        // Code the compiler cannot cope with, such as an expression nested too deeply.
        if (messages.length === 0) messages.push({ type: "unrelated", paths: [path] });
      }
      for (const message of messages) await send(message);
    }
    await send({ type: "loaded", program: index, files: loadedBy(program, request) });
    await send({ type: "timed", program: index, files: files.length, ms: Math.round(performance.now() - start) });
  }
}

/** The files a program loaded, counted from the root, without the compiler's libraries and what is installed. */
function loadedBy(program: ts.Program, { root, boundary }: RelateRequest): string[] {
  const within = (file: string) => {
    const path = relative(boundary, file);
    return path !== "" && !path.startsWith("..") && !isAbsolute(path) && !/(^|[\\/])node_modules[\\/]/.test(path);
  };
  return [...new Set(program.getSourceFiles().map(f => f.fileName).filter(within).map(f => relative(root, f).replaceAll("\\", "/")))].sort(ordinal);
}

/** `disk` has the root as its boundary: templates are read through it. */
async function readOne({ root }: ReadRequest, disk: () => Disk, path: string): Promise<WorkerMessage> {
  try {
    const bytes = readFileSync(join(root, path));
    const text = decode(bytes);
    if (text.includes("\0")) return { type: "skipped", path, reason: "not a text file" };
    if (isMinified(path, text)) return { type: "minified", path };
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (isVue(path)) return { type: "file", facts: readVueFile(path, text, hash, readSfc(text)) };
    // Only a file that names Angular can hold a component; others never load the parser.
    const templates = text.includes("@angular/core") ? new CompanionReader(await templateParser(), disk(), root) : undefined;
    return { type: "file", facts: readFile(path, text, hash, templates) };
  } catch (e) {
    if (e instanceof RangeError) return { type: "skipped", path, reason: "nested too deeply" };
    return { type: "skipped", path, reason: (e as NodeJS.ErrnoException).code ?? "could not be read" };
  }
}

/** Code that a tool has packed for browsers: JavaScript whose lines nobody could read. */
function isMinified(path: string, text: string): boolean {
  return isMinifiedName(path) || isPlainJavaScript(path) && text.length > 5000 && text.length / text.trim().split("\n").length > 500;
}
