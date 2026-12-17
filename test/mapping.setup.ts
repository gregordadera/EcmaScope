import { readFileSync, writeFileSync } from "node:fs";
import { MAPPING_VERSION } from "../src/model/build.ts";
import { VERSION } from "../src/version.ts";
import { expectedHash, isDraft, RECORD, type MappingRecord } from "./mapping.ts";

/** After UPDATE_EXPECTED=1 npm test: records what test/expected holds now, if the mapping version allows it. */
export function teardown(): void {
  if (!process.env.UPDATE_EXPECTED) return;
  const recorded = JSON.parse(readFileSync(RECORD, "utf8")) as MappingRecord;
  const expected = expectedHash();
  if (expected === recorded.expected && MAPPING_VERSION === recorded.version) return;
  // From 0.1.0 on, the same code that gives another model needs a new number: then the record stays and the test fails.
  if (MAPPING_VERSION === recorded.version && !isDraft(VERSION)) return;
  writeFileSync(RECORD, `${JSON.stringify({ version: MAPPING_VERSION, expected } satisfies MappingRecord, undefined, 2)}\n`);
}
