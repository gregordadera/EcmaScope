/**
 * The schemas of the tools, and their own check of the arguments. The SDK could check them, but in words of its own: a
 * caller such as CodeCivitas reads the words of a refusal (`Unknown include value(s): a, b`), and an agent needs to read
 * what to do next. The schemas stay flat, as some hosts drop what they do not understand: no `null`, no `anyOf`, no `$ref`.
 */

export type TextArgument = {
  type: "string";
  minLength: 1;
  description: string;
};

export type ChoiceArgument = {
  type: "array";
  uniqueItems: true;
  items: { type: "string"; enum: string[] };
  description: string;
};

/** One of a few words. */
export type WordArgument = {
  type: "string";
  enum: string[];
  description: string;
};

export type NumberArgument = {
  type: "integer";
  minimum: number;
  maximum: number;
  description: string;
};

export type InputSchema = {
  type: "object";
  properties: Record<string, TextArgument | ChoiceArgument | WordArgument | NumberArgument>;
  required?: string[];
  additionalProperties: false;
};

/** Arguments a tool cannot take, said in one sentence that names what it can. */
export class ArgumentError extends Error {}

export type Arguments = Record<string, string | string[] | number | undefined>;

/** Checks what a call brings against the schema of its tool, the first problem first. */
export function checkArguments(tool: string, schema: InputSchema, given: Record<string, unknown> | undefined): Arguments {
  const args = given ?? {};
  const names = Object.keys(schema.properties);
  const unknown = Object.keys(args).filter(name => !Object.hasOwn(schema.properties, name));
  if (unknown.length > 0) {
    const takes = names.length === 0 ? `${tool} takes no arguments.` : `${tool} takes ${names.join(", ")}.`;
    throw new ArgumentError(`Unknown argument${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. ${takes}`);
  }
  for (const name of schema.required ?? []) {
    if (args[name] === undefined) throw new ArgumentError(`${tool} needs ${name}: ${schema.properties[name]!.description}`);
  }
  const checked: Arguments = {};
  for (const [name, rule] of Object.entries(schema.properties)) {
    const value = args[name];
    if (value === undefined) continue;
    if (rule.type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < rule.minimum || value > rule.maximum) {
        throw new ArgumentError(`${name} must be a whole number between ${rule.minimum} and ${rule.maximum}.`);
      }
      checked[name] = value;
    } else if ("enum" in rule && rule.type === "string") {
      if (typeof value !== "string" || !rule.enum.includes(value)) throw new ArgumentError(`${name} must be one of: ${rule.enum.join(", ")}.`);
      checked[name] = value;
    } else if (rule.type === "string") {
      if (typeof value !== "string") throw new ArgumentError(`${name} must be a string. ${rule.description}`);
      if (value.trim() === "") throw new ArgumentError(`${name} must not be empty. ${rule.description}`);
      checked[name] = value;
    } else {
      const known = rule.items.enum;
      if (!Array.isArray(value) || value.some(v => typeof v !== "string")) {
        throw new ArgumentError(`${name} must be a list of strings. Known: ${known.join(", ")}.`);
      }
      const strange = [...new Set((value as string[]).filter(v => !known.includes(v)))];
      // The words of the contract of export_model for `include`: the caller reads the names after the colon.
      if (strange.length > 0) throw new ArgumentError(`Unknown ${name} value(s): ${strange.join(", ")}. Known: ${known.join(", ")}.`);
      checked[name] = [...new Set(value as string[])];
    }
  }
  return checked;
}
