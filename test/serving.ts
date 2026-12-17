import { serve } from "../src/mcp/server.ts";

/**
 * The server as `ecmascope mcp` starts it, with another program in the place of the compiler: for tests of what happens
 * while it works. Arguments: the program, and optionally the seconds of --answer-within.
 */
const [worker, within] = process.argv.slice(2);
await serve({ warnings: [], ...(worker ? { worker } : {}), ...(within ? { answerWithinMs: Number(within) * 1000 } : {}) });
