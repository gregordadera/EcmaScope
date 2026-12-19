import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { deepStrictEqual } from "node:assert";
import { serialize } from "node:v8";
import { afterAll, beforeAll, expect, test } from "vitest";
import { analyze } from "../src/session/analyze.ts";
import { defaultFolder, MAX_HEAD_BYTES, Store, STORE_FORMAT, type Saved } from "../src/session/store.ts";
import { linesOf, type Analysis } from "../src/analysis.ts";
import { buildModel } from "../src/model/build.ts";
import { ALL_PARTS } from "../src/model/parts.ts";
import { VERSION } from "../src/version.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());
const shop = fileURLToPath(new URL("fixtures/shop", import.meta.url));

/** A real analysis, as a session holds it. */
let saved: Saved;
beforeAll(async () => {
  let taken: Saved["taken"] | undefined;
  const analysis = await analyze(shop, { onProject: (_, inputs) => { taken = inputs; } });
  saved = { analysis, taken: taken!, takenAt: 1_797_000_000_000, stamp: "sha256:0123", revision: "r2:0123-4567", analyzedAt: "2026-12-17T10:00:00.000Z" };
});

let folders = 0;
const storeIn = (name = `store${folders++}`) => new Store({ folder: join(temp.path, name), megabytes: 1024 });
const keyOf = (store: Store) => store.keyOf(saved.analysis.project.root, saved.analysis.project.top);

/** Writes, and gives the file. */
async function written(store: Store): Promise<string> {
  const key = keyOf(store);
  expect(await store.write(key, saved)).toEqual({ bytes: expect.any(Number) as number });
  return join(store.folder, key.name);
}

/** The parts of a file of the store: prefix, head, body. */
function partsOf(file: string): { prefix: Buffer; head: Buffer; body: Buffer } {
  const bytes = readFileSync(file);
  const headLength = bytes.readUInt32BE(20), at = 96;
  return { prefix: bytes.subarray(0, at), head: bytes.subarray(at, at + headLength), body: bytes.subarray(at + headLength) };
}

/** Puts a file together again with checksums and lengths that fit: only what was changed is wrong. */
function rewrite(file: string, head: Buffer, body: Buffer): void {
  const prefix = Buffer.from(partsOf(file).prefix);
  prefix.writeUInt32BE(head.length, 20);
  prefix.writeBigUInt64BE(BigInt(body.length), 24);
  createHash("sha256").update(head).digest().copy(prefix, 32);
  createHash("sha256").update(body).digest().copy(prefix, 64);
  writeFileSync(file, Buffer.concat([prefix, head, body]));
}

test("what is written is read back the same, maps and all", async () => {
  const store = storeIn();
  await written(store);
  const found = await store.read(keyOf(store));
  expect(found.note).toBeUndefined();
  deepStrictEqual(found.value, saved);
  expect(saved.analysis.project.missing.unsupported).toBeInstanceOf(Map);
  expect(found.value!.taken.snapshot.stats).toBeInstanceOf(Map);
  // The head alone holds what a revision is compared with.
  const head = await store.readHead(keyOf(store));
  expect([head.value?.revision, head.value?.stamp, head.value?.snapshot.stats.length]).toEqual([saved.revision, saved.stamp, saved.taken.snapshot.stats.size]);
});

test("the lines of relations come back in both forms the client keeps them in: a list, and an Int32Array", async () => {
  const store = storeIn();
  const files = saved.analysis.related.files;
  const listed = files.find(f => Array.isArray(f.lines));
  expect(listed, "shop has a file whose lines are a list").toBeDefined();
  // A file with more lines than LINES_IN_A_LIST keeps them in an Int32Array; shop has none that large.
  const packed = { ...listed!, lines: Int32Array.from(listed!.lines!) };
  const both = { ...saved, analysis: { ...saved.analysis, related: { ...saved.analysis.related, files: [...files, packed] } } };
  expect((await store.write(keyOf(store), both)).note).toBeUndefined();
  const found = await store.read(keyOf(store));
  deepStrictEqual(found.value, both);
  const back = found.value!.analysis.related.files;
  expect(back.at(-1)!.lines).toBeInstanceOf(Int32Array);
  for (const [i, file] of back.entries()) {
    for (let r = 0; r < file.relations.length; r++) expect(linesOf(file, r)).toEqual(linesOf(both.analysis.related.files[i]!, r));
  }
});

test("relations to the same place are stored with one object for it; the model from what is read is that of a fresh analysis", async () => {
  const store = storeIn();
  const fresh = await analyze(shop);
  const at = { providerVersion: VERSION, analyzedAt: new Date("2026-01-01T00:00:00.000Z"), stamp: saved.stamp };
  const relations = (analysis: Analysis) => analysis.related.files.flatMap(f => f.relations);
  const places = (analysis: Analysis) => new Set(relations(analysis).map(r => `${r.to.path}\0${r.to.key}`)).size;
  // Each relation has a place of its own as the compiler process sends them.
  expect(new Set(relations(fresh).map(r => r.to)).size).toBe(relations(fresh).length);
  expect(places(fresh)).toBeLessThan(relations(fresh).length);
  const kept = { ...saved, analysis: await analyze(shop) };
  expect((await store.write(keyOf(store), kept)).note).toBeUndefined();
  const found = await store.read(keyOf(store));
  const read = found.value!.analysis;
  expect(new Set(relations(read).map(r => r.to)).size).toBe(places(fresh));
  deepStrictEqual(read, fresh);
  expect(JSON.stringify(buildModel(read, at, ALL_PARTS))).toBe(JSON.stringify(buildModel(fresh, at, ALL_PARTS)));
});

test("nothing stored yet is no note", async () => {
  const store = storeIn();
  expect(await store.read(keyOf(store))).toEqual({});
  expect(await store.readHead(keyOf(store))).toEqual({});
});

test("the name of the file depends on the entry, and is the same for the same entry", () => {
  const store = storeIn();
  const a = keyOf(store), b = keyOf(store), c = store.keyOf(`${saved.analysis.project.root}x`, saved.analysis.project.top);
  expect(a.name).toMatch(/^[0-9a-f]{32}$/);
  expect(a).toEqual(b);
  expect(c.name).not.toBe(a.name);
  expect(a.material).toContain(process.versions.v8);
  // The versions of what EcmaScope depends on, from its package.json.
  const { dependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
  expect(a.material).toEqual(expect.arrayContaining(["typescript", "@angular/compiler", "@vue/language-core"].map(name => `${name} ${dependencies[name]}`)));
  expect(dependencies.typescript).toBe("6.0.3");
});

/** Each way a file can be wrong: what is done to it, and what the note says. */
const BROKEN: [string, (file: string) => void, RegExp][] = [
  ["cut short", file => truncateSync(file, statSync(file).size - 10), /cut short/],
  ["a byte of the body flipped", file => {
    const bytes = readFileSync(file);
    bytes[bytes.length - 5]! ^= 1;
    writeFileSync(file, bytes);
  }, /body does not match its checksum/],
  ["another format", file => {
    const bytes = readFileSync(file);
    bytes.writeUInt32BE(STORE_FORMAT + 1, 16);
    writeFileSync(file, bytes);
  }, /has format 2, not 1/],
  ["a head made for another key", file => {
    const { head, body } = partsOf(file);
    const parsed = JSON.parse(gunzipSync(head).toString("utf8")) as { material: string[] };
    parsed.material = [...parsed.material.slice(0, -1), "another entry"];
    rewrite(file, gzipSync(JSON.stringify(parsed)), body);
  }, /made for another entry or by another EcmaScope/],
  ["a head larger than the limit", file => {
    const bytes = readFileSync(file);
    bytes.writeUInt32BE(MAX_HEAD_BYTES + 1, 20);
    writeFileSync(file, bytes);
  }, /head is larger than 64 MB/],
  ["a body of the wrong form", file => {
    const { head } = partsOf(file);
    rewrite(file, head, gzipSync(serialize({ analysis: { project: [] } })));
  }, /body has the wrong form/],
  ["a body with other lengths than its head", file => {
    const { head } = partsOf(file);
    const analysis = { ...saved.analysis, project: { ...saved.analysis.project, files: saved.analysis.project.files.slice(1) } };
    const { top, hashes, installs } = saved.taken;
    rewrite(file, head, gzipSync(serialize({ analysis, top, hashes, installs })));
  }, /lengths its head names/],
  ["a body that is no gzip", file => {
    const { head } = partsOf(file);
    rewrite(file, head, Buffer.from("not packed"));
  }, /cannot be unpacked/],
  ["an empty file", file => writeFileSync(file, ""), /it is empty/],
  ["a file of another program", file => writeFileSync(file, "x".repeat(200)), /not a file of EcmaScope's store/],
];

test.each(BROKEN)("%s: set aside with a note, and deleted", async (_, damage, note) => {
  const store = storeIn();
  const file = await written(store);
  damage(file);
  const found = await store.read(keyOf(store));
  expect(found.value).toBeUndefined();
  expect(found.discarded).toBe(true);
  expect(found.note).toMatch(note);
  expect(found.note).toMatch(/^The stored analysis was set aside, as .*; it is analysed anew\.$/);
  expect(existsSync(file)).toBe(false);
});

test("a folder in the place of the file: set aside with a note, and left as it is", async () => {
  const store = storeIn();
  const file = await written(store);
  rmSync(file);
  mkdirSync(join(file, "inner"), { recursive: true });
  const found = await store.read(keyOf(store));
  expect([found.value, found.discarded, found.note]).toEqual([undefined, true, expect.stringMatching(/it is not a file/) as string]);
  expect(existsSync(join(file, "inner"))).toBe(true);
});

test("the head alone is checked as well", async () => {
  const store = storeIn();
  const file = await written(store);
  const { head, body } = partsOf(file);
  const bytes = Buffer.from(head);
  bytes[3]! ^= 1;
  writeFileSync(file, Buffer.concat([partsOf(file).prefix, bytes, body]));
  const found = await store.readHead(keyOf(store));
  expect([found.value, found.discarded, found.note]).toEqual([undefined, true, expect.stringMatching(/head does not match its checksum/) as string]);
  expect(existsSync(file)).toBe(false);
});

test("a cache folder inside the project, or around it, stores nothing of it", async () => {
  const project = temp.project({ "a.ts": "export const a = 1;" }, "around");
  const inside = new Store({ folder: join(project, "cache"), megabytes: 1024 });
  const key = inside.keyOf(project, project);
  expect(key.refused).toMatch(/lies inside the project, so nothing of it is stored/);
  expect(await inside.write(key, saved)).toEqual({ note: key.refused });
  expect(await inside.read(key)).toEqual({ note: key.refused });
  expect(existsSync(inside.folder)).toBe(false);
  const around = new Store({ folder: temp.path, megabytes: 1024 });
  expect(around.keyOf(project, project).refused).toMatch(/lies around the project/);
  // Beside it is fine.
  expect(new Store({ folder: join(temp.path, "beside"), megabytes: 1024 }).keyOf(project, project).refused).toBeUndefined();
});

test("a store that would take more than half of the cache is not written", async () => {
  const store = new Store({ folder: join(temp.path, "small"), megabytes: 0.01 });
  const { note } = await store.write(keyOf(store), saved);
  expect(note).toMatch(/would take more than half of the cache/);
  expect(existsSync(store.folder) ? readdirSync(store.folder) : []).toEqual([]);
});

test("without the memory for the buffers, nothing is written", async () => {
  const store = new Store({ folder: join(temp.path, "memory"), megabytes: 1024, freeMemory: () => 1 });
  expect((await store.write(keyOf(store), saved)).note).toMatch(/^It was not stored: writing needs about \d+ MB of memory/);
  expect(existsSync(store.folder)).toBe(false);
});

test("the cache folder has to be absolute", () => {
  expect(() => new Store({ folder: "cache", megabytes: 1 })).toThrow(/absolute path/);
});

test("the cache folder of each system", () => {
  expect(defaultFolder("win32", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "C:\\Users\\a")).toBe("C:\\Users\\a\\AppData\\Local\\ecmascope\\cache");
  expect(defaultFolder("win32", {}, "C:\\Users\\a")).toBe("C:\\Users\\a\\AppData\\Local\\ecmascope\\cache");
  expect(defaultFolder("darwin", {}, "/Users/a")).toBe("/Users/a/Library/Caches/ecmascope");
  expect(defaultFolder("linux", { XDG_CACHE_HOME: "/x/cache" }, "/home/a")).toBe("/x/cache/ecmascope");
  // XDG says a relative path is to be ignored.
  expect(defaultFolder("linux", { XDG_CACHE_HOME: "cache" }, "/home/a")).toBe("/home/a/.cache/ecmascope");
  expect(defaultFolder("linux", {}, "/home/a")).toBe("/home/a/.cache/ecmascope");
});

test("two servers write the same key a hundred times while a third reads: every read is whole or nothing, and no draft is left", async () => {
  const folder = join(temp.path, "shared"), file = join(temp.path, "saved.v8"), stop = join(temp.path, "writers-done");
  writeFileSync(file, serialize(saved));
  const child = (mode: string, times: number) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL("store-child.ts", import.meta.url)), mode, folder, file, String(times), stop], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.setEncoding("utf8").on("data", (s: string) => { out += s; });
    p.stderr.setEncoding("utf8").on("data", (s: string) => { err += s; });
    p.on("exit", code => (code === 0 ? resolve(JSON.parse(out) as Record<string, unknown>) : reject(new Error(err))));
  });
  // The reader goes on until both writers are done: however fast each process starts, it reads while they write, and after.
  const reading = child("read", 300);
  const [a, b] = await Promise.all([child("write", 100), child("write", 100)]);
  writeFileSync(stop, "");
  const reader = await reading;
  expect(reader).toMatchObject({ wrong: 0, discarded: [] });
  expect(reader.reads).toBeGreaterThanOrEqual(300);
  expect((reader.valid as number) + (reader.missing as number)).toBe(reader.reads);
  expect(reader.valid).toBeGreaterThan(0);
  // Some renames can fail while the other server renames: then that one's file is there.
  expect((a.stored as number) + (b.stored as number)).toBeGreaterThan(0);
  expect(readdirSync(folder)).toEqual([keyOf(new Store({ folder, megabytes: 1024 })).name]);
}, 120_000);

test.skipIf(process.platform === "win32")("only its user can read the store", async () => {
  const store = storeIn("private/cache");
  const file = await written(store);
  expect(statSync(store.folder).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});
