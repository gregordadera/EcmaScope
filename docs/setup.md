# Setting up EcmaScope for an agent

EcmaScope is a local MCP server. Your agent starts it as a program on your machine and talks to it on stdin and stdout.
Nothing leaves your machine.

## 1. Install it once

Needs [Node.js](https://nodejs.org) 24.15 or later (`node --version`).

```sh
npm install -g ecmascope
ecmascope --version
```

To update later: `npm install -g ecmascope@latest`.

### Why installed, and not `npx`

Agents start MCP servers in the folder of the project you work on. `npx ecmascope` there makes npm read the project's
`.npmrc` before EcmaScope starts, and a `.npmrc` can tell npm to load a file of the project into Node.js
(`node-options=--require ./anything.js`) or to fetch the package from another registry. A project you do not trust
could run its code that way, before EcmaScope has read a single file. The installed command `ecmascope` is started by
Node.js directly and reads no `.npmrc`. If something was loaded anyway, through `NODE_OPTIONS`, EcmaScope says so when it
starts.

So every configuration below starts the installed command `ecmascope mcp`.

## 2. Add it to your agent

### Claude Code

```sh
claude mcp add --scope user ecmascope -- ecmascope mcp
```

`--scope user` makes it available in every project. Check with `claude mcp list`, or `/mcp` inside Claude Code.

### Codex

```sh
codex mcp add ecmascope -- ecmascope mcp
```

or in `~/.codex/config.toml`:

```toml
[mcp_servers.ecmascope]
command = "ecmascope"
args = ["mcp", "--answer-within", "50"]
```

Codex ends every tool call after 60 seconds unless `tool_timeout_sec` says otherwise. The first export of a large
project takes longer. With `--answer-within 50`, `export_model` answers after 50 seconds with how far the analysis is
and asks the agent to call again; the analysis goes on in between. Instead you can raise the limit, for example
`tool_timeout_sec = 600`, and leave `--answer-within` out.

### Cursor

In `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "ecmascope": { "command": "ecmascope", "args": ["mcp"] }
  }
}
```

Then check under **Settings → MCP** that the server shows its tools.

### Any other host

Most hosts take the same JSON as Cursor: a command `ecmascope` with the argument `mcp`. If the host ends calls after a
fixed time, add `"--answer-within", "<seconds a little below that time>"` to the arguments. Hosts that only wait a fixed
time after each report of progress need nothing: when the host asks for progress, a call reports at least every 5
seconds.

### From the MCP Registry

EcmaScope is listed in the [MCP Registry](https://registry.modelcontextprotocol.io) as
`io.github.gregordadera/ecmascope`. Hosts and catalogues that set up a server from there usually start an npm package
with `npx`, in the folder of the project, which is just what the section above warns of. After adding it that way,
install EcmaScope once (step 1) and change the entry to the installed command: `"command": "ecmascope"` with
`"args": ["mcp"]`, as for Cursor above, instead of `npx` with the package name.

### Windows

npm installs the command as `ecmascope.cmd`. A host that cannot start it by its name (it says the command was not
found, or `spawn EINVAL`) can start it through `cmd`:

```json
{ "command": "cmd", "args": ["/c", "ecmascope", "mcp"] }
```

This still starts the installed command; `cmd` reads no `.npmrc`.

## 3. Try it

Ask your agent for the server's info (the tool `server_info`), then for a model of a project: "Export the model of
this project to `<absolute path>/app.model.json`". The agent names the project by the absolute path of its folder, its
`package.json` or a `tsconfig.json`. Questions such as "Who uses `calculateTotal`?" go to the tools `find_symbol`,
`find_usages` and `describe_symbol`; what they answer is in the [README](../README.md#questions-about-the-code).

The same works without an agent:

```sh
ecmascope export path/to/project --out project.model.json
```

What a model looks like: [example.md](example.md). When something goes wrong:
[troubleshooting.md](troubleshooting.md).

## Open the model in CodeCivitas

[CodeCivitas](https://github.com/gregordadera/CodeCivitas) shows the model as a city. Its
documentation says how to open a TypeScript or JavaScript project.
