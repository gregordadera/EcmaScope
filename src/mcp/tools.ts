import { about } from "../session/info.ts";
import type { InputSchema } from "./arguments.ts";

/**
 * What an agent reads when it connects. Codex keeps the first 512 characters, Claude Code 2048: what matters comes first.
 * test/mcp.test.ts holds both lengths.
 */
export const INSTRUCTIONS = [
  "EcmaScope reads TypeScript and JavaScript projects with the TypeScript compiler. It never runs or installs them.",
  "Name a project by the absolute path of its folder, package.json or tsconfig.json.",
  "export_model writes the whole project as a model file. The first call on a project analyses it; a large one takes minutes.",
  "If a call is cut off, the analysis goes on: call again.",
  "find_symbol, find_usages and describe_symbol answer from the last analysis, up to 2 s old; the id one of them gives, the others take.",
  "An answer with stale: true comes from the state before a change, which is being refreshed; lines in changed files may be off. \"Still analysing\" names the seconds to wait before asking again.",
  "server_info tells how far an analysis is.",
].join(" ");

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: InputSchema;
  /** Whether it is destructive or idempotent says something only of a tool that changes something (MCP specification). */
  annotations: { readOnlyHint: true; openWorldHint: false } | { readOnlyHint: false; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export const SERVER_INFO: ToolDefinition = {
  name: "server_info",
  title: "About this server",
  description: "TypeScript/JavaScript: the version of EcmaScope and its compiler, its limits, and the projects it holds with how far their analysis is. Answers at once, also while an export runs.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: READ_ONLY,
};

export const EXPORT_MODEL: ToolDefinition = {
  name: "export_model",
  title: "Write the model of a project",
  description: "TypeScript/JavaScript: writes a whole project as a model file (codecivitas.model/0.1): its packages, types, members and what uses what. Nothing of the project is run or installed. A large project takes minutes. If the call is cut off by a time limit, the analysis goes on: call again with the same arguments.",
  inputSchema: {
    type: "object",
    properties: {
      sessionId: { type: "string", minLength: 1, description: "Absolute path of what to analyse: a folder, a package.json or a tsconfig.json." },
      outputPath: { type: "string", minLength: 1, description: "Absolute path of the .json file the model is written to. Missing folders are created. Only another model is ever replaced." },
      include: {
        type: "array", uniqueItems: true, items: { type: "string", enum: [...about().parts] },
        description: "The optional parts. Without it the model holds projects, types and the relations between types only.",
      },
      unlessRevision: {
        type: "string", minLength: 1,
        description: "The revision of the file the caller already has, with the same parts. If the project still has it, nothing is written and the answer says unchanged.",
      },
    },
    required: ["sessionId", "outputPath"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/**
 * The name every tool gives the project: `sessionId`, the name of the contract of CodeCivitas. The queries use it too, so an
 * agent that has called export_model calls them the same way. A test with agents found no call that took another name.
 */
export const PROJECT = "sessionId";


const project = {
  type: "string", minLength: 1,
  description: "Absolute path of the project's folder, package.json or tsconfig.json; may be left out when one is loaded.",
} as const;
/** The symbol of find_usages and describe_symbol: what names one declaration. */
const symbol = { type: "string", minLength: 1, description: "An id from find_symbol, a name, Type.member or module#name." } as const;
const limit = { type: "integer", minimum: 1, maximum: 100, description: "How many to list, 1 to 100; default 30." } as const;

export const FIND_SYMBOL: ToolDefinition = {
  name: "find_symbol",
  title: "Find declarations by name",
  description: "TypeScript/JavaScript: types, modules and members whose name contains a text, with id, file and line. Exact names first, then those that start with it; production before tests.",
  inputSchema: {
    type: "object",
    properties: {
      symbol: { type: "string", minLength: 1, description: "A name or part of one, in any case, or Type.member." },
      [PROJECT]: project,
      kind: { type: "string", enum: ["type", "member"], description: "Types (modules, classes, interfaces, enums) or members (functions, methods, fields) only." },
      limit,
    },
    required: ["symbol"],
    additionalProperties: false,
  },
  annotations: READ_ONLY,
};

export const FIND_USAGES: ToolDefinition = {
  name: "find_usages",
  title: "Find what uses a declaration",
  description: "TypeScript/JavaScript: who uses a type, module or member, with file, line and lines of use; direct and indirect users counted, production and tests apart. Calls through an interface or base class are listed apart as possible.",
  inputSchema: {
    type: "object",
    properties: {
      symbol,
      [PROJECT]: project,
      limit,
    },
    required: ["symbol"],
    additionalProperties: false,
  },
  annotations: READ_ONLY,
};

export const DESCRIBE_SYMBOL: ToolDefinition = {
  name: "describe_symbol",
  title: "Describe a declaration",
  description: "TypeScript/JavaScript: one type, module or member: place, signature, summary, notes, members, inheritance, what it uses and how many use it.",
  inputSchema: {
    type: "object",
    properties: { symbol, [PROJECT]: project },
    required: ["symbol"],
    additionalProperties: false,
  },
  annotations: READ_ONLY,
};

export const TOOLS: ToolDefinition[] = [EXPORT_MODEL, SERVER_INFO, FIND_SYMBOL, FIND_USAGES, DESCRIBE_SYMBOL];
