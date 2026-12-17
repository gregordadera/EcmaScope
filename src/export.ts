import { addCalls, noCalls, type Calls } from "./compiler/facts.ts";
import { buildModel } from "./model/build.ts";
import type { Model } from "./model/model.ts";
import { analyze, type AnalysisMeasures, type AnalyzeOptions } from "./session/analyze.ts";
import { stampOf, type Taken } from "./session/stamp.ts";
import { VERSION } from "./version.ts";

export interface ExportOptions extends Omit<AnalyzeOptions, "onMeasured"> {
  /** The time written into the model; now, unless a test wants the same file twice. */
  analyzedAt?: Date;
  /** What the run cost, told once at its end. */
  onMeasured?: (measures: ExportMeasures) => void;
}

/** Milliseconds of each stage, and what the compiler process used. */
export interface ExportMeasures {
  ms: AnalysisMeasures["ms"] & { build: number };
  compiler: AnalysisMeasures["compiler"];
  calls: Calls;
}

/** Reads what a folder, a package.json or a tsconfig.json stands for and returns its model. Runs nothing of it. */
export async function exportModel(entry: string, options: ExportOptions = {}): Promise<Model> {
  const { analyzedAt, onMeasured, ...rest } = options;
  let measured: AnalysisMeasures | undefined, taken: Taken | undefined;
  const analysis = await analyze(entry, { ...rest, onMeasured: m => (measured = m), onProject: (_, inputs) => (taken = inputs) });
  const start = performance.now();
  const stamp = stampOf(analysis.project, taken!, analysis.read);
  const model = buildModel(analysis, { providerVersion: VERSION, analyzedAt: analyzedAt ?? new Date(), stamp });
  if (onMeasured && measured) {
    onMeasured({
      ms: { ...measured.ms, build: Math.round(performance.now() - start) }, compiler: measured.compiler,
      calls: analysis.related.files.reduce((sum, f) => addCalls(sum, f.calls), noCalls()),
    });
  }
  return model;
}
