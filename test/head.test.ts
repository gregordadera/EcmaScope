import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { isModel, readHead } from "../src/model/head.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());
const file = (name: string, text: string) => {
  const path = join(temp.path, name);
  writeFileSync(path, text);
  return path;
};

test("the head is read from the start of a file, written in any form", () => {
  const source = { provider: "x", revision: "r2:a-b", parts: ["members"], counts: { types: 1 }, note: "a } and a \" and ü", n: 12345 };
  const head = { schema: "codecivitas.model/0.1", source: { provider: "x", revision: "r2:a-b", parts: ["members"], note: "a } and a \" and ü", n: 12345 } };
  const long = "x".repeat(10_000);
  expect(readHead(file("compact.json", JSON.stringify({ schema: head.schema, source, types: [long] })))).toEqual(head);
  expect(readHead(file("pretty.json", `﻿${JSON.stringify({ schema: head.schema, source, types: [long] }, undefined, 2)}`))).toEqual(head);
  // Another order, with a long value between: read in pieces.
  expect(readHead(file("later.json", JSON.stringify({ comment: long, source, schema: head.schema })))).toEqual(head);
  // The rest of the file need not be there: nothing beyond the head is read.
  expect(readHead(file("cut.json", `${JSON.stringify({ schema: head.schema, source }).slice(0, -1)},"types":[{"id":`))).toEqual(head);
});

test("what is no model has no head, or one of another schema", () => {
  expect(readHead(join(temp.path, "nothing.json"))).toBeUndefined();
  for (const text of ["", "[1]", "{ \"mine\": true }", "{ \"schema\": 1 }", "not json"]) {
    expect(isModel(file("other.json", text)), text).toBe(false);
  }
  expect(readHead(file("mine.json", `{ "schema": "mine/1", "source": [] }`))).toEqual({ schema: "mine/1", source: {} });
  expect(isModel(file("model.json", `{"schema":"codecivitas.model/0.1"}`))).toBe(true);
});
