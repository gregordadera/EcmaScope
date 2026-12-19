// First, so that it runs before the compiler and everything else is loaded.
import "./lockdown.ts";
import ts from "typescript";
import { answer } from "./answer.ts";
import type { Request, WorkerMessage } from "./facts.ts";
import { cpuMs, startPulses } from "./pulse.ts";

/**
 * The process the compiler runs in. It is started by client.ts only and answers one request after the other, until its
 * channel is closed. A file that breaks the compiler costs that file; running out of memory costs this process only.
 */
process.once("disconnect", () => process.exit(0));
// Sent from within work that does not wait: a sign of life that cannot go out is not missed.
startPulses(message => process.send!({ ...message, cpuMs: cpuMs() }, undefined, undefined, () => {}));
process.on("message", (request: Request) => {
  answer(request, send)
    .then(() => send({ type: "done", compilerVersion: ts.version, peakMb: Math.round(process.resourceUsage().maxRSS / 1024) }))
    .catch(e => send({ type: "failed", message: e instanceof Error ? e.message : String(e) }));
});

/** Waits until the message is out, so that a large project does not pile up in memory. */
function send(message: WorkerMessage): Promise<void> {
  return new Promise((resolve, reject) => process.send!({ ...message, cpuMs: cpuMs() }, undefined, undefined, e => (e ? reject(e) : resolve())));
}
