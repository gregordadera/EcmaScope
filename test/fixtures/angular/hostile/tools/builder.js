// Would leave a mark if anyone ran it. EcmaScope reads it as text and never runs it.
require("node:fs").writeFileSync(require("node:path").join(__dirname, "..", "RAN-builder"), "ran");
module.exports = { build() {}, create() {} };
