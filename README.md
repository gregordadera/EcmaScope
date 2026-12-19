# EcmaScope

Semantic code intelligence for TypeScript and JavaScript over MCP.

> **Status: 0.1.1, a preview.** Install it with `npm install -g ecmascope` (Node.js 24.15 or later) and
> add `ecmascope mcp` to your agent as [docs/setup.md](docs/setup.md) says. The command `ecmascope export` reads a
> package or a whole workspace and writes its files, types and members and the relations between them as a model,
> knows what Next.js calls in an app and what the templates of Angular components and Vue files name. Nuxt projects are
> read, but the components and functions Nuxt imports by itself are not followed. The MCP server
> `ecmascope mcp` writes the same model for an agent and answers its questions about symbols: where one is declared,
> what it is and who uses it.

## What it is meant to become

EcmaScope is planned as a local [MCP](https://modelcontextprotocol.io) server that analyses a TypeScript or JavaScript
project with the TypeScript compiler and answers questions an AI agent has about it:

- where a symbol is declared and who uses it,
- how classes, interfaces, modules and functions relate,
- and the whole project as one code model: projects, types, members and the relations between them, written as a JSON
  file in the open `codecivitas.model/0.1` format.

That model can be read by any tool. [CodeCivitas](https://github.com/gregordadera/CodeCivitas) shows it as a city.

## Try it from source

Needs Node.js 24.15 or later.

```
npm ci
npm run build
node dist/cli/main.js export <folder | package.json | tsconfig.json> --out shop.model.json
```

The model names in its `warnings` what could not be read or found. Installed dependencies are not needed, but with them
almost every call finds its target. A large project takes half a minute and up to 3 GB of memory, the repository of VS Code
with its 17,000 files six minutes and several GB; what is too much for the memory of the compiler, or keeps it busy with one file for two
minutes, costs the relations of its part, not the model. Node.js older than 24 is named at the start; a project too large
for the memory of EcmaScope itself ends with a message that says what to do instead.

[docs/mapping.md](docs/mapping.md) says what becomes what in the model, and how IDs are built;
[docs/example.md](docs/example.md) shows a model of a small shop, part by part.

`npm run typecheck` and `npm test` check the code. The contract tests check the models with `codecivitas validate
--strict`, the validator of the format: the exact devDependency `codecivitas` once it is installed, or, if set,
`ECMASCOPE_VALIDATOR`, the path of a `codecivitas` command of version 0.3.0 or later. Without either, they are skipped.

## The MCP server

`ecmascope mcp` serves the same over [MCP](https://modelcontextprotocol.io) on stdin and stdout, to an agent or to
CodeCivitas. Start it as an installed command, not with `npx` (see below). In the configuration of an agent host
([docs/setup.md](docs/setup.md) has the steps for Claude Code, Codex, Cursor and others):

```json
{ "mcpServers": { "ecmascope": { "command": "ecmascope", "args": ["mcp"] } } }
```

It has five tools: two for the model, described here, and three for questions, described in the next section.

- `export_model` writes the model of a project to a file. The agent names the project by the absolute path of its
  folder, its `package.json` or a `tsconfig.json`, and the file by an absolute path ending in `.json`; missing folders are
  made, and only another model is ever replaced. `include` adds members, the relations between members, notes,
  summaries and `httpCalls`. With `unlessRevision`, the revision of a file the agent already has, nothing is written while the project
  is unchanged. The server tells that from the revision alone, without the old file and, after a restart, without a
  new analysis.
- `server_info` tells the versions, the limits, the cache folder and the projects the server holds, with how far their
  analysis is, whether it came from the cache and whether the project is watched. It answers at once, also while an
  export runs.

The server holds up to three projects, each in a thread of its own, and lets one go after 30 minutes without a call.
One analysis runs at a time. While a project is unchanged, a model with other parts or to another file costs no new
analysis, and a call that comes while the project is analysed waits for that analysis.

**What EcmaScope keeps on disk.** What the server and `ecmascope export` analyse is kept in the cache folder of the user,
so that a server started anew has an unchanged project ready in seconds instead of minutes, and a changed one reads only
what changed. The folder is `%LOCALAPPDATA%\ecmascope\cache` on Windows, `~/Library/Caches/ecmascope` on macOS and
`$XDG_CACHE_HOME/ecmascope` or `~/.cache/ecmascope` elsewhere; never a folder in the project, nor one the project lies in.
It holds one file per project, with what the model holds and more: the text of comments and the absolute paths of the
project on this machine. Outside Windows the folder is readable by you only (`0700`, files `0600`). A stored analysis is
used only when its checksums, the versions it was made with and its shape hold; anything else deletes it, and the project
is analysed anew. Several servers share the folder without waiting for each other. It grows to 1 GB at most; what was not
used for 30 days goes first. `--cache-dir <folder>` and `--cache-mb <n>` change the place and the size, `--no-cache` turns
it off, and `ecmascope cache` shows what it holds; `ecmascope cache clear` deletes it.

**Watching.** A project the server holds is watched: after a change it is analysed again in the background, at a lower
priority, so that the next question is answered at once. The answers do not depend on it: before each answer the server
looks at the inputs as before, so they are right also when an event is lost. On network drives, or when the system
allows no more watchers (Linux watches each folder on its own), it is slower after a change, nothing more;
`ecmascope mcp --no-watch` turns it off, and `server_info` says per project whether it is watched, and if not, why.

**Outgoing HTTP calls.** The part `httpCalls` lists where the code sends an HTTP request: with `fetch`, `XMLHttpRequest`,
Angular's `HttpClient`, `axios`, `ky`, `ofetch` or a generated client, each with its verb, its address as far as the code
fixes it, the member around it and the line. CodeCivitas matches them with the routes of a backend. A client is known by
its written import, so the result is the same whether the project is installed or not; an address whose front is not
known says so with `baseKnown: false`. What is left out, such as test code and bases from configuration, the model says
in `analyses.httpCalls.limits`. The rules are in [docs/mapping.md](docs/mapping.md#outgoing-http-calls).

**Large projects.** The first call on a project analyses it, which takes minutes for the largest. When the agent's host
asks for progress, the call reports it, at most once a second. If the host cancels the call or cuts it off, nothing is
written, but the analysis goes on: calling again with the same arguments finds it, finished or still running. Some hosts
end every call after a fixed time, often 60 seconds. For them start `ecmascope mcp --answer-within 50`: after so
many seconds `export_model` answers how far the analysis is and asks the agent to call again, instead of being cut off
without a word. Hosts that only wait a fixed time after each report of progress need nothing of that: when no file is
done for 5 seconds, as while the compiler builds a program of ten thousand files, the call reports what it is doing and
for how long.

## Questions about the code

Three tools answer from the analysis the server holds. They take the project like `export_model`, as `sessionId`, and may
leave it out when the server holds only one project. A symbol is named by the id one of them gave, by its name, as
`Type.member` or as `module#name`; the ids are those of the model.

- `find_symbol` finds declarations whose name contains a text, exact names first, production before tests:

  ```json
  { "symbol": "page", "sessionId": "/work/shop" }
  ```
  ```json
  { "symbols": { "items": [
      { "id": "t:@example/shop|src/ui/page", "kind": "module", "name": "page", "file": "src/ui/page.ts", "line": 1 },
      { "id": "m:@example/shop|src/ui/page#page", "kind": "function", "name": "page", "file": "src/ui/page.ts", "line": 5,
        "signature": "export function page(index: number): string" },
      { "id": "t:@example/shop|src/orders/order#Page", "kind": "type alias", "name": "Page<T>", "file": "src/orders/order.ts", "line": 15 } ],
    "count": 3, "totalFound": 3, "truncated": false },
    "completeness": { "state": "exact" } }
  ```

- `find_usages` lists who uses a declaration, each user with its file, the line it is declared on and the lines of use.
  It counts direct users (their code names it) and indirect ones (they use a direct user, and so on), production and
  tests apart:

  ```json
  { "symbol": "calculateTotal", "sessionId": "/work/shop" }
  ```
  ```json
  { "symbol": { "id": "m:@example/shop|src/orders/pricing#calculateTotal", "kind": "function", "file": "src/orders/pricing.ts", "line": 10 },
    "completeness": { "state": "lowerBound", "reasons": [
      "7 of 29 calls in the project are on values of unknown type or by names computed at run time; some may be this one.",
      "3 imports lead to no file." ] },
    "users": { "direct": { "production": 1, "tests": 0 }, "indirect": { "production": 1, "tests": 1 }, "possible": { "production": 0, "tests": 0 } },
    "usedBy": { "items": [
      { "id": "m:@example/shop|src/orders/cart#Cart.total", "file": "src/orders/cart.ts", "line": 48, "kind": "call", "count": 1, "lines": [49] } ],
      "count": 1, "totalFound": 1, "truncated": false } }
  ```

- `describe_symbol` tells one declaration: its place and span, signature, summary, notes, role, members, what it
  inherits and what inherits it, what it uses and how many use it. `{ "symbol": "Cart" }` answers, among the rest:

  ```json
  { "symbol": { "id": "t:@example/shop|src/orders/cart#Cart", "kind": "class", "name": "Cart" },
    "file": "src/orders/cart.ts", "line": 13, "summary": "The lines one customer is about to buy.",
    "notes": [ { "kind": "caution", "text": "The checkout service reads its fields by name", "file": "src/orders/cart.ts", "line": 11 } ],
    "members": { "items": [ { "name": "add", "kind": "method", "line": 39, "signature": "add = (line: OrderLine): void" } ], "count": 11 },
    "next": "find_usages lists every user with its lines." }
  ```

What the answers say:

- **`completeness`** says how far a number can be trusted. `exact` means the analysis found nothing in the project that
  could hide a user from it. `lowerBound` means there may be more, and `reasons` says why: calls on values of unknown
  type or by names computed at run time, imports that lead to no file, files the compiler gave up on or took too long
  with, and for an interface the classes that fit it by their shape alone. Even `exact` counts only what the compiler
  can follow: a name in a string or a configuration file, a name built at run time and code outside the project are not
  seen.
- **`possible`** users call a member of the same name through an interface or a base class that the symbol's type
  implements or extends. Whether such a call reaches this symbol is decided at run time, so they are counted and listed
  apart and never mixed into the direct users.
- **Not found, ambiguous, unused** are three different answers. A name that matches nothing says so and gives the
  nearest declared name; a name that matches several gives them as `candidates`, never one of them guessed; a symbol that
  is found and has no user says `0` with its `completeness` and a note of how many files were looked through and what
  is not seen. A zero is what the analysis found, not proof that nothing uses the symbol: check for names in strings and
  configuration before deleting it.
- **`stale`.** An answer comes from the last analysis, up to 2 seconds old. When files have changed since, the server
  refreshes the analysis; if that takes longer than 20 seconds, the answer comes from the state before with
  `stale: true` and the number of changed files, and lines in those files may be off. Without any state yet, the answer
  is "Still analysing" with the seconds to wait.
- Lists stop at `limit` (default 30, at most 100) and say `truncated`; no answer is larger than 16 KB.

**After a change.** The first analysis of a project is the expensive one. When only the content of files has changed, the
next one reads just those files again, and it relates again only the compiler programs (one per `tsconfig`) that loaded
one of them; everything else is kept. Adding or deleting a file, or changing a `tsconfig.json`, a `package.json` or what
is installed, means a full analysis. A project that is one large program, with one `tsconfig` for all its code, gains
only the reading: relating that program again takes about as long as the first time. Measured on six open-source
projects: a change in a file that only a small program loads took 2 to 11 % of the time of a full analysis; in a project
of one program it took 90 to 94 %, and in one where a single program loads two thirds of the files, a change in that
program took about 70 %. Every refresh gave the same model as a full analysis.

## Projects you do not trust

Reading a project must not run it.

- EcmaScope runs no script, installs nothing and starts no program, not even Git. `next.config`, `vite.config` and other
  configuration that is code is not loaded. `package.json` and `tsconfig.json` are read as data, and plugins named in them
  are left alone. The compiler is always the one EcmaScope brings along.
- Angular templates are read with the template parser EcmaScope brings along, with fixed options; `angular.json` and
  `angularCompilerOptions` are not read. A `templateUrl` is followed only to an `.html`, `.htm` or `.svg` file of at most
  2 MB inside the folder you name; any other is named in `warnings`.
- Vue files are read with the tools of Vue's language server that EcmaScope brings along, with fixed options:
  `vueCompilerOptions` is not read, because the plugins it names would be loaded as code.
- The compiler works in a process of its own, under the permission model of Node.js: it is refused writing through
  `node:fs`, starting programs and reading a path outside the project, the compiler, the template parser of Angular and
  the tools for Vue files. A link that lies inside one of these places is followed by Node.js; there EcmaScope's own
  check holds. The permission model is a second line, not a sandbox ([SECURITY.md](SECURITY.md) says more).
- Nothing outside the repository is read (without one: outside the workspace, the package or the folder you name), whatever
  a tsconfig or a link points to. Only to find out where the repository begins, EcmaScope looks for `.git`, `package.json` and
  `pnpm-workspace.yaml` in the folders above.
- It writes one file into the place you name, the model you ask for, and replaces nothing but another model. Besides
  it, only what it analysed is kept, in the cache folder of the user, never in the project (see above); no lock file.
- Control characters in names and messages of the project are removed or spelled out.

Start the installed command, not `npx ecmascope` in the folder of the project: there npm obeys the `.npmrc` of the project,
which can load code before EcmaScope even starts.

[SECURITY.md](SECURITY.md) says what EcmaScope promises here, where in the code each promise is kept, and how to report a
weakness privately.

The model itself holds names, paths and signatures of the project. Of its code it only holds the default values of parameters
and the values of enums, which are part of signatures; those of constants are left out, as they can be secrets. Of its
comments it holds the first sentence of documentation comments, the reasons of `@ai` notes and `@deprecated`, and the
text of `TODO`, `FIXME` and `HACK` lines.

## More

- [docs/setup.md](docs/setup.md): adding EcmaScope to Claude Code, Codex, Cursor and other hosts
- [docs/troubleshooting.md](docs/troubleshooting.md): when something goes wrong, and what the warnings in a model mean
- [docs/example.md](docs/example.md): a model, part by part
- [docs/mapping.md](docs/mapping.md): what becomes what, and how IDs are built
- [CHANGELOG.md](CHANGELOG.md): what each version brings
- [SECURITY.md](SECURITY.md): what is promised for projects you do not trust, and how to report a weakness

## License

Apache License 2.0, see [LICENSE](LICENSE).
