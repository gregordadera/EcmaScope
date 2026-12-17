import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Analysis } from "../src/analysis.ts";
import { buildModel } from "../src/model/build.ts";
import { ALL_PARTS, DEFAULT_INCLUDE, PARTS, unknownParts, unknownPartsMessage, type ModelOfParts, type Part } from "../src/model/parts.ts";
import { analyze } from "../src/session/analyze.ts";
import { PASSED, validate, VALIDATOR } from "./validator.ts";

const folder = mkdtempSync(join(tmpdir(), "ecmascope-parts-"));
/** Away from this repository, whose installed packages its imports would find. */
const shop = join(folder, "shop");
cpSync(fileURLToPath(new URL("./fixtures/shop", import.meta.url)), shop, { recursive: true });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const options = { providerVersion: "0.0.0", analyzedAt: new Date("2026-01-01T00:00:00Z") };
let analysis: Analysis;
beforeAll(async () => {
  analysis = await analyze(shop);
});

/** Every choice of parts that leaves out one or keeps one, and none. */
const CHOICES: Part[][] = [[], ...ALL_PARTS.map(p => [p]), ...ALL_PARTS.map(p => ALL_PARTS.filter(q => q !== p))];

test("the command line's model has every part, and is the same with them named", () => {
  const whole = buildModel(analysis, options);
  expect(whole.source.parts).toEqual(["members", "memberEdgesCompact", "notes", "summaries", "httpCalls"]);
  expect(JSON.stringify(buildModel(analysis, options, ALL_PARTS))).toBe(JSON.stringify(whole));
  expect(JSON.stringify(buildModel(analysis, options, [...ALL_PARTS].reverse()))).toBe(JSON.stringify(whole));
});

test("without include, export_model holds projects, types and the relations between types only", () => {
  const whole = buildModel(analysis, options), model = buildModel(analysis, options, DEFAULT_INCLUDE);
  expect(DEFAULT_INCLUDE).toEqual([]);
  expect(Object.keys(model)).toEqual(["schema", "source", "projects", "types", "edges", "warnings", "analyses"]);
  expect(model.source.parts).toEqual([]);
  expect(model.source.counts).toEqual({ ...whole.source.counts, members: 0, memberEdges: 0 });
  expect(Object.keys(model.analyses)).toEqual(["members", "edges", "roles", "generated"]);
  expect(model.types.filter(t => t.notes || t.aiTags || t.summary)).toEqual([]);
  // The rest is what the whole model says.
  expect(model.edges).toEqual(whole.edges);
  expect(model.types.map(t => t.id)).toEqual(whole.types.map(t => t.id));
  expect(model.types.map(t => t.metrics)).toEqual(whole.types.map(t => t.metrics));
  expect(model.types.map(t => t.role)).toEqual(whole.types.map(t => t.role));
});

test("each part brings what its row says, and the compact relations bring the members", () => {
  const whole = buildModel(analysis, options);
  const has = (model: ModelOfParts, part: Part) => {
    const { lists, facts, analyses } = PARTS[part] as (typeof PARTS)[Part];
    const nodes = [...model.types, ...model.members ?? []];
    return lists.every(l => model[l] !== undefined) && analyses.every(a => model.analyses[a] !== undefined)
      && facts.every(f => nodes.some(n => n[f] !== undefined));
  };
  expect(ALL_PARTS.every(p => has(whole, p))).toBe(true);
  for (const part of ALL_PARTS) {
    const model = buildModel(analysis, options, [part]);
    const brought = part === "memberEdgesCompact" ? ["members", part] : [part];
    expect(model.source.parts).toEqual(brought);
    expect(ALL_PARTS.filter(p => has(model, p))).toEqual(brought);
  }
  const notes = buildModel(analysis, options, ["notes"]);
  expect(notes.types.map(t => [t.notes, t.aiTags])).toEqual(whole.types.map(t => [t.notes, t.aiTags]));
  expect(notes.types.filter(t => t.notes).length).toBeGreaterThan(0);
  // Counted on what the file holds: with summaries but without members, no member is counted.
  const summaries = buildModel(analysis, options, ["summaries"]).analyses.summaries!;
  expect(summaries).toMatchObject({ types: whole.analyses.summaries.types, members: 0, membersTotal: 0 });
  expect(whole.analyses.summaries.membersTotal).toBeGreaterThan(0);
});

test("httpCalls: looked and found none is an empty list with a total of 0, and the part alone holds no member", () => {
  const model = buildModel(analysis, options, ["httpCalls"]);
  expect(model.source.parts).toEqual(["httpCalls"]);
  expect(model.analyses.httpCalls).toEqual({ version: 1, total: 0, cap: 5000, byClient: {}, items: [], meaning: expect.any(String), limits: expect.any(Array) });
  expect(model.members).toBeUndefined();
  expect(unknownParts(["httpCalls"])).toEqual([]);
  // The revision describes the analysis, not the parts.
  expect(model.source.revision).toBe(buildModel(analysis, options, DEFAULT_INCLUDE).source.revision);
});

test("a part that is not known is refused in the words of the contract", () => {
  expect(unknownParts(["members", "notes"])).toEqual([]);
  // The form that is not compact is none of ours: the caller asks again for memberEdgesCompact.
  expect(unknownParts(["members", "memberEdges", "usage", "memberEdges", "constructor"])).toEqual(["memberEdges", "usage", "constructor"]);
  expect(unknownPartsMessage(["memberEdges", "usage"])).toBe("Unknown include value(s): memberEdges, usage");
});

test.skipIf(!VALIDATOR)("codecivitas validate --strict accepts the model with any choice of parts", () => {
  for (const choice of CHOICES) {
    const file = join(folder, `shop-${choice.join("-") || "none"}.json`);
    writeFileSync(file, JSON.stringify(buildModel(analysis, options, choice)));
    expect(validate(file), choice.join(", ")).toEqual(PASSED);
  }
});
