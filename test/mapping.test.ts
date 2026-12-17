import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { MAPPING_VERSION } from "../src/model/build.ts";
import { VERSION } from "../src/version.ts";
import { expectedHash, isDraft, RECORD, type MappingRecord } from "./mapping.ts";

// UPDATE_EXPECTED writes the expected files while this runs; the record follows once all are written.
test.skipIf(!!process.env.UPDATE_EXPECTED)("the expected models belong to the version of the mapping", () => {
  const recorded = JSON.parse(readFileSync(RECORD, "utf8")) as MappingRecord;
  const how = isDraft(VERSION)
    ? "Until 0.1.0 the mapping is a draft: UPDATE_EXPECTED=1 npm test records the change and may keep the number."
    : "Raise MAPPING_VERSION in src/model/build.ts and docs/mapping.md, then UPDATE_EXPECTED=1 npm test.";
  expect(expectedHash(), `test/expected changed, but the mapping version is still ${MAPPING_VERSION}. ${how}`).toBe(recorded.expected);
  expect(MAPPING_VERSION, "The mapping version changed: UPDATE_EXPECTED=1 npm test records it.").toBe(recorded.version);
});
