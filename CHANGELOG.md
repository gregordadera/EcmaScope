# Changelog

All notable changes to EcmaScope. Versions follow [Semantic Versioning](https://semver.org); before 1.0 a minor
version may change behaviour, and the notes say so. Changes to the mapping (what becomes what in the model, and how IDs
are built) are named here and get a new mapping version in [docs/mapping.md](docs/mapping.md).

## 0.1.1 · 2026-12-19

Closes gaps around the compiler process and brings three dependencies up to date. The mapping is the same (version 1).

### Security

- The compiler process is started without the built-in `node:sqlite` (`--no-experimental-sqlite`). The permission
  model of Node.js 24 does not cover that module: with 0.1.0 on Node.js 24, code running in that process could have
  created SQLite databases outside the project and read those there. No way to make code run there is known. Should a
  later Node.js offer the module all the same, the process ends before it reads any file of the project.
- The trace file of the compiler process goes to the null device (`--trace-event-file-pattern`). Node.js 24 lets
  `node:trace_events` write it without any right to write: with 0.1.0 on Node.js 24, code running in that process could
  have left trace files in any folder the process may read, the project among them, and replaced files of the same
  name there. No way to make code run there is known.
- `process._debugProcess`, `process.kill` and `process._kill` are removed from the compiler process before anything
  else is loaded. The permission model of Node.js 24 does not cover them: with 0.1.0 on Node.js 24, code running in
  that process could have started the debugger of another Node.js process of the same user, EcmaScope itself among
  them, and run code there with all of that process's rights. This was reproduced on Windows; on Linux and macOS a
  signal does the same, as Node.js documents. No way to make code run in the compiler process is known. Should a later
  Node.js not let one of them be removed, the process ends before it reads any file of the project.
- The compiler process is also started with `--freeze-flags-after-init`, with `--diagnostic-dir` on the null device and
  with `--disable-sigusr1`. With 0.1.0 on Node.js 24, code running in that process could have written files without any
  right to write, through a flag of V8 set at run time or a snapshot of the heap near its limit. No signal starts the
  debugger of the compiler process now.

### Vue

- In the templates of Vue files, an element without an end tag, such as `<img …>` or `<input …>`, no longer counts as a
  name that leads nowhere, and a name in one of its attributes that contains the name of the tag (`@mousemove="imgMove"`)
  finds its member again. This comes with `@vue/language-core` 3.4.3. The model of a project with Vue can therefore
  have another revision, another count in a warning and a use more; the IDs stay the same.

### MCP

- Invalid parameters of a method of the protocol are answered with the error code `-32602`, no longer with `-32603`,
  and large messages on stdin are read in linear time. Both come with `@modelcontextprotocol/server` 2.6.0.

### Dependencies

- `@angular/compiler` 22.3.4, `@vue/language-core` 3.4.3, `@modelcontextprotocol/server` 2.6.0.

## 0.1.0 · 2026-12-17

The first release. EcmaScope reads a TypeScript or JavaScript project with the TypeScript compiler, without running
it, and serves what it finds to an AI agent over MCP or writes it as a model in the open format
`codecivitas.model/0.1`, which [CodeCivitas](https://github.com/gregordadera/CodeCivitas) shows as a city.

Needs Node.js 24.15 or later. Install it once with `npm install -g ecmascope`; see [docs/setup.md](docs/setup.md).

### Command

- `ecmascope export <folder | package.json | tsconfig.json> [--out <file.json>]` writes the model of a project.
  Exit codes: 0 written, 1 failed, 2 wrong usage, 130 stopped. Ctrl+C leaves an older model as it was.
- `ecmascope mcp [--answer-within <seconds>] [--no-watch]` serves the same to an agent over MCP on stdin and stdout, for
  clients of the protocol versions before and after 2026-07-28.
- What `export` and `mcp` analyse is kept in the cache folder of the user, so that an unchanged project is ready in
  seconds after a restart and a changed one reads only what changed. `--cache-dir`, `--cache-mb` (1 GB by default) and
  `--no-cache`; `ecmascope cache` shows what it holds, `ecmascope cache clear` deletes it.
- `ecmascope --version`, `ecmascope --help`.

### MCP tools

- `export_model` writes the model of a project to a file the agent names. Optional parts: members, the relations
  between members, notes and summaries. With `unlessRevision` nothing is written while the project is unchanged; the
  server tells that from the revision alone, also after a restart. Progress at most once a second; when nothing
  finishes for 5 seconds, the call says what it is doing. A call that is cancelled writes nothing, and the analysis goes
  on for the next call. `--answer-within` makes the call answer in time for hosts that end every call after a fixed
  time.
- `server_info` tells the versions, the limits, the cache folder and the projects the server holds, also while an export
  runs; per project whether it came from the cache (`restored`), is being stored (`saving`) and is watched (`watching`),
  and if not, why.
- A project the server holds is watched: after a change it is analysed again in the background, at a lower priority,
  so that the next question is answered at once. Answers are right without it too; `--no-watch` turns it off.
- `find_symbol` finds types, modules and members whose name contains a text, exact names first and production before
  tests, each with its id, file, line and signature. Arguments: `symbol`, `sessionId`, `kind` (`type` or `member`),
  `limit` (1 to 100, default 30).
- `find_usages` lists who uses a type, module or member, each user with its file, the line it is declared on and the
  lines of use; direct, indirect and possible users (calls through an interface or a base class) are counted apart,
  production and tests apart. Arguments: `symbol` (an id, a name, `Type.member` or `module#name`), `sessionId`, `limit`.
- `describe_symbol` tells one declaration: place, signature, summary, notes, role, members, inheritance, what it uses
  and how many use it. Arguments: `symbol`, `sessionId`.
- Every answer of the three says in `completeness` whether its numbers are exact or a lower bound, and why. A zero says
  how many files were looked through and what is not seen (names in strings or configuration, names built at run time,
  code outside the project); it is what the analysis found, not proof that nothing uses the symbol. Not found,
  ambiguous and unused are three different answers. The queries answer from an analysis at most 2 seconds old; while a
  change is being taken in, an answer from the state before says `stale: true`. No answer is larger than 16 KB.
- After a change of the content of files, the next analysis reads only those files again and relates again only the
  compiler programs that loaded them; adding or deleting a file, or changing a setting or what is installed, means a
  full analysis.
- The server holds up to three projects, each in a thread of its own, and lets one go after 30 minutes without a call.
  One analysis runs at a time; two calls to the same file wait for each other.

### What is read

- A folder, a `package.json` (its package, or every package of its workspace: npm, Yarn and pnpm workspaces) or a
  `tsconfig.json` (the files it covers, with its `references`).
- `.ts .tsx .js .jsx .mts .cts .mjs .cjs .vue` files; `.gitignore`, installed packages, build output, minified files and
  files over 2 MB are left out and counted in `warnings`.
- Test files become a project of their own (`<package>.test`).
- Access: what a package offers to others through its `exports`, `main` or `types` is `public`, any other export
  `internal`, the rest `private`.
- Vue single-file components: the scripts (`<script setup>`, `<script>` and the options API) and the template of a
  `.vue` file, read with Vue's own language tools at a fixed version that comes with EcmaScope, never with those of the
  project, and with fixed options, so no plugin of the project is loaded. A template in another language (`lang="pug"`)
  or file (`<template src>`), styles and blocks of their own are not read. See
  [docs/mapping.md](docs/mapping.md#vue).

### What becomes what

- Every file is a module with a type of its own; classes, interfaces, enums, type aliases, namespaces, objects that
  hold functions, and React components become types; functions, methods, properties, fields, constructors and hooks
  become members, with lines, signature and cyclomatic complexity.
- IDs are built from written names only: `t:<package>|<module>#<Type>` and `m:<package>|<module>#<name>`, the module
  path without its extension. The same code keeps its IDs from run to run and from machine to machine.
- Relations between types and between members: `call`, `inherit` and `use`, each with the number of places, followed
  through re-exports, `module.exports` and object literals to the declaration itself. Calls are counted by target, and
  `warnings` say how many lead nowhere and why.
- Outgoing HTTP calls in `analyses.httpCalls`: `fetch`, `XMLHttpRequest`, Angular's `HttpClient`, `axios`, `ky`,
  `ofetch` and generated clients, known by where their name comes from; one entry per place with verb, path (fixed parts,
  the rest as `${expression}`), the declaration around it, and `baseKnown: false` when something may stand before the
  address. Wrappers of one stage are followed; user, password, query and anchor of an address, headers and bodies are
  never written. Test code is counted, not listed. See [docs/mapping.md](docs/mapping.md#outgoing-http-calls).
- Vue: a `.vue` file is a module (its ID keeps `.vue`); the code of `<script setup>` and of the options API gives its
  members; the template is a member `~template` with `call` and `use` to the components, directives and members it names.
- React and Next.js: components and hooks, also when wrapped in `memo`, `forwardRef`, `styled` and the like; roles from
  the conventions of Next.js (`Page`, `View`, `Endpoint`, `Middleware`), and server actions in files with
  `"use server"`.
- Angular: templates (`template` and `templateUrl`) are read with the template parser of Angular, without running any
  of the project: which components, directives, pipes, inputs, outputs and members a template uses; roles from routes
  and bootstrap.
- Notes of the author (`@ai key="value"`), `@deprecated`, `@public`, `TODO`, `FIXME`, `HACK` and suppressed
  `no-unused-vars`; the first sentence of documentation comments as a summary; generated files, output kind and public
  API of packages.
- `source.mappingVersion` names the version of these rules; `source.revision` changes exactly when the model would.

### Safety

- Nothing of the project is run or installed, no program is started, nothing outside the project's root is read, and
  only a model is ever replaced. The compiler runs in a process that Node.js's permission model keeps from writing,
  from starting programs and from reading anything but the project and the compiler. See [SECURITY.md](SECURITY.md).
- Limits: the compiler may spend 120 s of its own processor time without finishing a file; the analysis has a quarter
  of the machine's memory, the compiler half. What is too much costs the relations of that part, not the model, and
  `warnings` say which. See [docs/troubleshooting.md](docs/troubleshooting.md).

### Known limits

- Not read yet: `.svelte` and `.astro` files; they are counted in `warnings`. Nuxt's own imports of components and
  composables, and components registered globally, are not followed.
- No programming interface: the package is the command `ecmascope` only.
