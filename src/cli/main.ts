#!/usr/bin/env node
// Asked before anything else is loaded. Plain code only up to here: an old Node.js must be able to read it.
import { nodeProblem } from "./node.ts";

const problem = nodeProblem(process.versions.node);
if (problem === undefined) void import("./run.ts");
else {
  process.stderr.write(`ecmascope: ${problem}\n`);
  process.exitCode = 1;
}
