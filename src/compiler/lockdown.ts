/**
 * What the compiler process must not have, although the permission model of Node.js leaves it there. worker.ts imports
 * this before everything else, so it is seen to before the compiler or any of its mates is loaded; it imports Node.js only.
 */
import { writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// process._debugProcess starts the debugger of another Node.js process of the user, EcmaScope itself among them, and that
// runs what it is told with all rights. On Linux and macOS a signal does the same, which process.kill sends. Nothing in the
// compiler process sends one: it ends when its channel is closed.
const REMOVED = ["_debugProcess", "kill", "_kill"];
for (const name of REMOVED) Reflect.deleteProperty(process, name);
// What a module imports from node:process by name is a copy: without this it would keep the functions.
syncBuiltinESMExports();

// A Node.js that no longer lets one of these be kept out must not bring it back without a word: then this process ends
// before it is asked about any file.
for (const name of REMOVED) if (name in process) end(`keeps process.${name} in it`);
if (process.getBuiltinModule("node:sqlite") !== undefined) end("gives it node:sqlite although it was started without, and the permission model may not cover that module");

function end(why: string): never {
  writeSync(2, `EcmaScope cannot restrict its compiler process as it has to: Node.js ${process.versions.node} ${why}. ` +
    "No file of the project was read. Run EcmaScope with Node.js 24.\n");
  process.exit(1);
}
