import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { Sessions, Turns } from "../src/session/sessions.ts";
import type { Exported, Written } from "../src/session/thread.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const project = (name: string) => temp.project({
  "package.json": `{ "name": "${name}" }`,
  "src/a.ts": "export class A { run(): B { return new B(); } }",
  "src/b.ts": "export class B {}",
}, name);
const out = (name: string) => join(temp.path, `${name}.model.json`);
const job = (name: string) => ({ out: out(name), include: [] });
/** Without unlessRevision a file is always written. */
const typesOf = (exported: Exported) => (exported as Written).counts.types;

test("two projects one after the other and at the same time, each in its own thread", async () => {
  const sessions = new Sessions();
  try {
    const [a, b] = [project("one"), project("two")];
    await sessions.export(a, job("one-1"));
    await sessions.export(b, job("two-1"));
    expect(sessions.loaded).toEqual([a, b]);
    const [x, y] = await Promise.all([sessions.export(a, job("one-2")), sessions.export(b, job("two-2"))]);
    expect([typesOf(x), typesOf(y)]).toEqual([4, 4]);
    for (const name of ["one-1", "two-1", "one-2", "two-2"]) expect(JSON.parse(readFileSync(out(name), "utf8")).source.counts.types).toBe(4);
    const items = sessions.items();
    expect(items.map(i => [i.sessionId, i.state])).toEqual([[a, "current"], [b, "current"]]);
    expect(items[0]).toMatchObject({ files: 2, types: 4, filesWithoutRelations: 0 });
  } finally {
    await sessions.close();
  }
});

test("the same project named twice at once is analysed once", async () => {
  const sessions = new Sessions();
  try {
    const a = project("twice");
    await Promise.all([sessions.export(a, job("twice-1")), sessions.export(a, job("twice-2"))]);
    expect(sessions.items()).toMatchObject([{ state: "current", analyses: 1 }]);
  } finally {
    await sessions.close();
  }
});

test("a fourth project lets the one go that was used longest ago", async () => {
  const sessions = new Sessions();
  try {
    const names = ["p1", "p2", "p3", "p4"];
    const folders = names.map(project);
    for (const [i, folder] of folders.entries()) await sessions.export(folder, job(names[i]!));
    expect(sessions.loaded).toEqual(folders.slice(1));
  } finally {
    await sessions.close();
  }
});

test("a project that runs out of memory ends alone, and says so at once for a while", async () => {
  const [small, large] = [project("small"), project("large")];
  const sessions = new Sessions({ memoryMb: id => (id === large ? 8 : 512) });
  try {
    const message = "The project needs more memory than EcmaScope may use here (8 MB, a quarter of this machine). Name a part of it instead: the folder of a package, or a tsconfig.json.";
    await sessions.export(small, job("small-1"));
    await expect(sessions.export(large, job("large-1"))).rejects.toThrow(message);
    expect(existsSync(out("large-1"))).toBe(false);
    const start = performance.now();
    await expect(sessions.export(large, job("large-2"))).rejects.toThrow(message);
    expect(performance.now() - start).toBeLessThan(100);
    expect(sessions.items().map(i => [i.sessionId, i.state])).toEqual([[small, "current"], [large, "failed"]]);
    expect(typesOf(await sessions.export(small, job("small-2")))).toBe(4);
  } finally {
    await sessions.close();
  }
});

test("turns are given one after the other, in the order asked", async () => {
  const turns = new Turns();
  const order: string[] = [];
  const first = await turns.take();
  const second = turns.take().then(release => { order.push("second"); release(); });
  const third = turns.take().then(release => { order.push("third"); release(); });
  order.push("first");
  first();
  first();
  await Promise.all([second, third]);
  expect(order).toEqual(["first", "second", "third"]);
});
