// Loaded as code, this ends the process that loads it: EcmaScope must only ever read it as text.
require("node:fs").writeFileSync(require("node:path").join(__dirname, "RAN-plugin"), "");
process.exit(7);
throw new Error("plugin.js was loaded");
