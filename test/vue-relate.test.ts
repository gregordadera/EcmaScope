import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import type { Model } from "../src/model/model.ts";
import { VUE_RELATIONS } from "./cases.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

/** Relations between members and between types as `call a#f -> b#g`, with the count when there is more than one. */
function relations(model: Model): string[] {
  const short = (id: string) => id.replace(/^[tm]:p\|/, "");
  const { kinds, rows } = model.memberEdgesCompact;
  const members = rows.map(([from, to, kind, count]) => `${kinds[kind]} ${short(model.members[from]!.id)} -> ${short(model.members[to]!.id)}${count > 1 ? ` ${count}` : ""}`);
  const types = model.edges.map(e => `${e.kind} ${short(e.from)} -> ${short(e.to)}${e.count > 1 ? ` ${e.count}` : ""}`);
  return [...members, ...types].sort();
}

let projects = 0;
test.each(VUE_RELATIONS)("a Vue file: $form", async ({ files, gives, not = [] }) => {
  const all = relations(await exportModel(temp.project({ "package.json": JSON.stringify({ name: "p" }), ...files }, `project ${++projects}`)));
  expect(all).toEqual(expect.arrayContaining(gives));
  const once = all.map(r => r.replace(/ \d+$/, ""));
  for (const wrong of not) expect(/ \d+$/.test(wrong) ? all : once).not.toContain(wrong);
}, 60_000);
