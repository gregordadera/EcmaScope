# Troubleshooting

EcmaScope says what went wrong in words, on stderr for the command and in the answer of a tool for an agent. This page
explains the messages you are most likely to see, and what to do.

## "EcmaScope needs Node.js 24.15.0 or later"

EcmaScope checks the version of Node.js before it loads anything else. It starts its compiler process under the
permission model of Node.js, as a second line behind its own checks ([SECURITY.md](../SECURITY.md)), and the parser of
Angular templates it brings along needs 24.15.

Install a current Node.js from [nodejs.org](https://nodejs.org) or switch with your version manager (`nvm use 24`,
`fnm use 24`, `volta install node@24`). Agents start the command with the Node.js they find on their `PATH`, which
can differ from the one in your terminal: check `node --version` in the environment the agent runs in, or give the full
path of a newer `node` in its configuration.

## The agent cannot start the server

- **Command not found**: `ecmascope` is not installed, or npm's global folder is not on the `PATH` of the agent. Run
  `npm install -g ecmascope`, then `ecmascope --version`. `npm prefix -g` shows where npm puts global commands.
- **Windows, `spawn EINVAL` or "not recognized"**: start it through `cmd`, see [setup.md](setup.md#windows).
- **"NODE_OPTIONS has loaded … before EcmaScope could start"**: the server was started with `npx`, or `NODE_OPTIONS` is
  set in the agent's environment. Start the installed command instead; see [setup.md](setup.md#why-installed-and-not-npx).

## "The project needs more memory than EcmaScope may use here"

The analysis of one project may use a quarter of the machine's memory (at least 2 GB, at most 8 GB), the compiler
process half of it (at most 16 GB). A project that needs more stops with this message, and nothing is written. The
server remembers the failure for 10 minutes and gives the same answer at once instead of trying again.

Name a part of the project instead: the folder of one package, or a `tsconfig.json`. A machine with more memory raises
the limits by itself.

## Relations are missing for some files

`warnings` in the model name the files:

- **"files were too much for the compiler; their relations are missing"**: the compiler process ran out of memory on
  one program (the files of one `tsconfig`). EcmaScope starts it again and goes on; only that program loses its
  relations. Its types and members are in the model.
- **"files belong to a program the compiler took too long for; their relations are missing"**: the compiler spent
  more than 120 seconds of its own processor time without finishing a file. That points to a type that keeps the
  compiler busy (deeply recursive generics, for example). The time counts the compiler's own work, so a busy machine
  does not trigger it, it only makes the analysis slower.

## The first export takes long, or the agent's call is cut off

The first call on a project analyses it: seconds for a small one, minutes for the largest (the repository of VS Code,
17,000 files, takes about six). Later calls on an unchanged project cost no new analysis.

When the host cuts a call off, nothing is written but the analysis goes on: call again with the same arguments, and
the call finds it, finished or still running. For hosts that end every call after a fixed time, start the server with
`--answer-within` a little below that time ([setup.md](setup.md#codex)).

## "The entry covers no source file; the model is empty."

EcmaScope found no file it reads under what you named. Check that:

- you named the folder of the project, its `package.json` or a `tsconfig.json` (not a single source file);
- the files end in `.ts .tsx .js .jsx .mts .cts .mjs .cjs .vue`; `.svelte` and `.astro` are
  not read yet;
- they are not left out by a `.gitignore`, or as build output in `dist`, `build` or `coverage` without TypeScript;
- a `tsconfig.json` named as the entry covers them (`"files": []` without `references` covers nothing).

## Warnings

A model always lists in `warnings` what could not be read or found; the command prints them on stderr as well. Most are
expected in a project that is not installed:

| Warning | Meaning | What to do |
|---|---|---|
| imported packages are not installed | relations that need the types of those packages are missing | install the project's dependencies (`npm install` in the project, your decision; EcmaScope never does it) |
| calls lead to something that could not be found | calls on values of type `any`, of imports that lead nowhere, by computed names | nothing; the share tells how complete the call graph is |
| files have syntax errors | what could be read is in the model | fix the files, or ignore |
| files are larger than 2 MB / minified | taken for generated code and left out | nothing |
| files in dist, build or coverage folders … taken for the output of a build | left out | if they are written by hand, add TypeScript there or name their `tsconfig` |
| folders are packages / repositories of their own | left out | name that folder to read it |
| files the tsconfig covers lie outside its folder | left out, as paths in the model never lead out of the entry | name the folder above |
| links were not followed | links can lead out of the project | nothing |
| more source files than fit into one model | the last ones, by path, are missing | name a folder or a package |

## Reporting a problem

Open an issue on [GitHub](https://github.com/gregordadera/EcmaScope/issues) with `ecmascope --version`, `node --version`,
the operating system, the command or tool call and its message. Security problems go through the private route in
[SECURITY.md](../SECURITY.md), not into an issue.
