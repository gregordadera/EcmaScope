# EcmaScope

**Semantic code intelligence for TypeScript and JavaScript over MCP.**

> **Status: in development.** There is no release yet. The first version, 0.1, is being built in a private repository and
> will be published here together with its source code. Until then this repository holds only this page.

## What it is

EcmaScope is a local [MCP](https://modelcontextprotocol.io) server for TypeScript and JavaScript projects. It reads a
project with the real TypeScript compiler and lets your AI agent ask what a text search cannot answer reliably:

- **Where is this declared, and who uses it?** Symbols and their usages across packages, resolved by the compiler, not
  guessed from names.
- **How does the code hang together?** Which class extends which, who implements an interface, which function calls
  which, what a module imports.
- **What does the whole project look like?** EcmaScope writes the project as one code model: packages, modules, types,
  members and the relations between them, as a JSON file in the open `codecivitas.model/0.1` format.

Any tool can read that model. [CodeCivitas](https://github.com/gregordadera/CodeCivitas) shows it as a city you can
walk through with your agent, and a TypeScript frontend can stand next to a C# backend in the same world.

## Planned for 0.1

- Workspaces with many packages (npm, pnpm, Yarn), `tsconfig` project references, plain JavaScript as well.
- React and Next.js (components, hooks, what Next.js calls in an app), Angular components and their templates, Vue
  single-file components.
- HTTP calls of a frontend, so a city can show which call reaches which service.
- Notes in the code that matter to an agent: `@deprecated`, TODO/FIXME, and `@ai key="value"` remarks.
- Tools for the agent: look up a symbol, find its usages, export the model of a project.

## Safe with projects you do not trust

Reading a project must never run it. EcmaScope is built around that rule:

- It runs no script of the project, installs nothing and starts no other program, not even Git. Configuration files
  that are code (`next.config`, `vite.config`, …) are not loaded, and plugins named in `tsconfig.json` are left alone.
- It always uses the TypeScript compiler it brings along, never the one in the project's `node_modules`.
- The compiler works in a process of its own that Node.js keeps from writing files, starting programs and reading
  anything but the project and the compiler.
- Nothing outside the project's repository is read, and the only file written is the model you ask for.

## Family

EcmaScope is the first of a small family of code-model servers for CodeCivitas.
Also in development: [SerpentScope](https://github.com/gregordadera/SerpentScope) for Python,
[GopherScope](https://github.com/gregordadera/GopherScope) for Go,
[ElephantScope](https://github.com/gregordadera/ElephantScope) for PHP and
[IslandScope](https://github.com/gregordadera/IslandScope) for Java and Kotlin.

## License

[Apache License 2.0](LICENSE). Copyright © 2026 Gregor Dadera.
