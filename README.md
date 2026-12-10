# ediFabric MCP Server

An [MCP](https://modelcontextprotocol.io) server for EDI, currently X12 and HIPAA. It lets AI assistants such as Claude, Cursor and GitHub Copilot convert EDI to JSON and back, validate files, and generate 997 and 999 acknowledgments, using [ediFabric Native](https://www.edifabric.com/docs/edifabric-native/introduction.html) on your own machine.

The same operations also come as a command, `edifabric`, for terminals, scripts and CI pipelines; see [Command line](#command-line).

This repository is the local server, **ediFabric EDI Toolkit**: your EDI files stay on your machine, as the server reads and writes them locally and returns summaries to the assistant rather than whole files. The same tools also run as a remote server with nothing to install, **ediFabric EDI Toolkit Cloud**; see [Cloud server](#cloud-server-no-install). [Use with AI assistants](https://www.edifabric.com/docs/edifabric-native/mcp-server.html) compares the two.

## Tools

| Tool | What it does |
|---|---|
| `parse_edi` | Converts an EDI file to JSON, saves it to a file, and summarizes the interchanges and transaction sets |
| `validate_edi` | Validates an EDI file up to HIPAA SNIP level 4, and returns each error with the segment it is in |
| `acknowledge_edi` | Saves a 999 or 997 for an X12 file, with a TA1 when the interchange asks for one |
| `build_edi` | Converts EDI JSON to an EDI file, or merges a folder of parts from `split_edi` back into one EDI file |
| `split_edi` | Splits an EDI file by transaction set or by a repeating loop, such as the claims of an 837, into JSON parts. Without a splitter, it saves each transaction set as its own EDI file |
| `describe_spec` | Describes a transaction set from the model the other tools use, standard or custom: its loops and segments with their JSON property names, or one segment's elements, types, lengths, codes and syntax rules. With `output: skeleton`, it makes JSON of the required parts to fill in for `build_edi` |
| `get_status` | Shows the license and how it's checked, where models come from and the allowed folders |

The tools detect the format from the file, and take an optional `format` to set it.

Options that come with ediFabric Native 2.0.0:

- `parse_edi` takes `typed_numbers`, which writes amounts, quantities and other numeric elements as JSON numbers instead of strings, with their implied decimals: `10050` in an N2 element is `100.50`.
- `build_edi` takes `use_models`, which builds each transaction by its model, as `parse_edi` finds it. A property name the model doesn't have is then an error that names it, instead of being skipped, and typed numbers get their leading zeros and implied decimals back, so JSON parsed with `typed_numbers` needs it. `model` builds every transaction by the model of that name.
- `parse_edi`, `validate_edi`, `acknowledge_edi`, `build_edi` and `split_edi` take `model_path`, a custom model's JSON file, for that call only. See [Models](#models).

Try asking:

- "Validate claims.837 at SNIP level 4 and explain each error."
- "Generate a 999 for every file in the inbound folder."
- "Convert po.edi to JSON, change the quantity on line 2 to 12, and build it back to X12."
- "What does an 856 in 004010 look like? Create a sample one."
- "Split claims.837 into one part per claim, remove the claims for patient Smith, and build the rest back into one file."

To look before you install, the server's [listing on Glama](https://glama.ai/mcp/servers/EdiFabric/edifabric-mcp) shows its tools and quality score, and runs it in the [MCP Inspector](https://glama.ai/mcp/inspector) in your browser.

## Split and merge

`split_edi` uses ediFabric Native's splitter, which reads the file one part at a time, so memory stays flat for large files. Give it a splitter, `split`, with three values:

| Value | What it is |
|---|---|
| `segment_id` | `ST` to split by transaction set, or the first segment of a repeating loop, such as `CLM` for the claims (loop 2300) of an 837 or `INS` for the members (loop 2000) of an 834 |
| `segment_depth` | The depth of that segment in the file's structure, `0` for `ST`. A loop that can sit in more than one place has a depth for each: in an 837P, claims are at depth 4 under the subscriber (loop 2000B) and at depth 5 under a patient (loop 2000C) |
| `loop_id` | The loop the segment starts, such as `2300` |

The values are in [EdiNation](https://edination.edifabric.com/), the free X12 editor: load one of your files, select **Parse**, select the loop's first segment in the **Structure** tab, and copy its **Splitter**, which is the three values as JSON. For the service lines of an 837P with patients in loop 2000C, it's:

```json
{ "segment_id": "LX", "segment_depth": 6, "loop_id": "2400" }
```

The parts are saved in the output folder:

| File | What it holds |
|---|---|
| `part-000001.json`, `part-000002.json`, ... | One transaction set or loop each, in file order, in the JSON of `parse_edi` |
| `envelope.json` | The rest of the file: the interchanges, with the arrays the parts came from left empty |
| `split.json` | The splitter, and for each part its file and where it goes back, as a JSON Pointer into `envelope.json` |

Edit the parts, or delete the ones you don't want. Then give the folder to `build_edi` as `input_path`: it puts each part listed in `split.json` back where it came from, in that order, leaves out the parts whose files are gone, and sets the trailer counts (`SE01`, `GE01`, `IEA01`) to match the result. To add a part, copy one, change it, and add it to `split.json`. The merged file isn't validated, so run `validate_edi` on it.

Without `split`, `split_edi` works as before: it saves each transaction set as its own EDI file, with the original envelopes and their counts set to 1.

## Cloud server (no install)

**ediFabric EDI Toolkit Cloud** runs the same tools as a remote MCP server, at `https://mcp.edifabric.com/mcp`, on the [ediFabric Cloud API](https://www.edifabric.com/docs/edifabric-cloud/introduction.html). Nothing to install: the assistant sends the EDI as text, up to 60,000 characters a call, and gets the results back, so it suits checking and explaining files rather than large batches. For files on disk, larger files, or EDI that must stay on your machine, install the local server below. Both servers take `typed_numbers` in `parse_edi` and `use_models` in `build_edi`. On the Cloud server, `build_edi` builds by the models unless `use_models` is false; on the local server, only when it's true.

- **Claude (claude.ai, Claude Desktop and mobile):** connect it from its listing in Claude's directory, [ediFabric EDI Toolkit Cloud](https://claude.ai/directory/connectors/edifabric-cloud), and sign in with your ediFabric account. Or add it yourself: on Claude's **Plugins** page, **Add**, **Add custom connector**, with the name *ediFabric EDI Toolkit Cloud* and the URL `https://mcp.edifabric.com/mcp`. Choose **Sign in now** and **Use Claude's published identity**, then sign in with your ediFabric account.
- **ChatGPT and Codex:** add it from its listing in their plugin directory, [ediFabric EDI Toolkit Cloud](https://chatgpt.com/plugins/plugin_asdk_app_6b09b1a10a548191a19d32a2364ae68c), and sign in with your ediFabric account. Use test or de-identified files there: OpenAI's directory doesn't allow plugins that process protected health information (PHI).
- **Claude Code:** `claude mcp add --transport http edifabric-cloud https://mcp.edifabric.com/mcp`, then `/mcp`, **edifabric-cloud**, **Authenticate**, and sign in with your ediFabric account in the browser.
- **Clients that take a header**, such as Cursor and VS Code, or Claude Code without signing in, can send your serial instead:
  ```bash
  claude mcp add --transport http edifabric-cloud https://mcp.edifabric.com/mcp --header "Ocp-Apim-Subscription-Key: YOUR_SERIAL"
  ```

When you sign in, the tools use one of your account's plans: Enterprise, Developer or Pay as you go first, then Enterprise Trial, then Community. With a serial, they use its plan; the demo serial works too. Tool calls count towards the plan's operations, as with the local server; `get_status` and `describe_spec` don't. Setup, data handling, limits and troubleshooting: [ediFabric EDI Toolkit Cloud](https://www.edifabric.com/docs/edifabric-native/mcp-server.html#cloud).

## Install

You need [Node.js](https://nodejs.org) 18 or later. The server runs on Windows x64, Linux x64 and arm64, and macOS on Apple silicon. On Linux, ediFabric Native needs ICU, which most distributions have; slim container images may not, so install it there, such as `apt-get install -y libicu76` on Debian 13.

Without `EDIFABRIC_SERIAL`, the server uses the free demo serial, which has a small daily quota and isn't for production. Use your own serial from [Your account](https://www.edifabric.com/docs/getting-started/your-account.html).

[![Add to Cursor](https://img.shields.io/badge/Add_to-Cursor-000000?logo=cursor)](https://cursor.com/en/install-mcp?name=edifabric&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBlZGlmYWJyaWMvbWNwIl19)
[![Install in VS Code](https://img.shields.io/badge/Install_in-VS_Code-0098FF?logo=visualstudiocode)](https://insiders.vscode.dev/redirect/mcp/install?name=edifabric&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40edifabric/mcp%22%5D%7D)
[![Claude Desktop bundle](https://img.shields.io/badge/Claude_Desktop-.mcpb-D97757?logo=claude)](https://github.com/EdiFabric/edifabric-mcp/releases/latest)

### Claude Code

Install it as a plugin, which asks for your serial and keeps it in your system's credential store:

```
/plugin marketplace add EdiFabric/edifabric-mcp
/plugin install edifabric@edifabric
```

Or add the server on its own:

```bash
claude mcp add edifabric -e EDIFABRIC_SERIAL=YOUR_SERIAL -- npx -y @edifabric/mcp
```

On Windows, outside WSL, run `npx` through `cmd`: `claude mcp add edifabric -e EDIFABRIC_SERIAL=YOUR_SERIAL -- cmd /c npx -y @edifabric/mcp`.

### Gemini CLI

```bash
gemini extensions install https://github.com/EdiFabric/edifabric-mcp
```

It starts with the demo serial. To use your own, set `EDIFABRIC_SERIAL` in your environment before starting Gemini CLI.

### Claude Desktop

Download `edifabric-mcp-<version>.mcpb` from the [latest release](https://github.com/EdiFabric/edifabric-mcp/releases/latest), then open it in Claude Desktop in one of these ways:

- double-click the file (installing Claude Desktop registers the `.mcpb` file type);
- drag the file onto the Claude Desktop window;
- in Claude Desktop, go to **Settings > Extensions > Advanced settings > Install Extension...** and select the file.

Claude Desktop shows the extension: select **Install**, then enter your serial and your EDI folder. The bundle includes everything, so you don't need Node.js.

Or add this to `claude_desktop_config.json`, under **Settings**, **Developer**, **Edit Config**:

```json
{
  "mcpServers": {
    "edifabric": {
      "command": "npx",
      "args": ["-y", "@edifabric/mcp"],
      "env": {
        "EDIFABRIC_SERIAL": "YOUR_SERIAL",
        "EDIFABRIC_ALLOWED_DIRS": "C:\\EDI"
      }
    }
  }
}
```

### Cursor

Add this to `.cursor/mcp.json` in your project, or to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "edifabric": {
      "command": "npx",
      "args": ["-y", "@edifabric/mcp"],
      "env": { "EDIFABRIC_SERIAL": "YOUR_SERIAL" }
    }
  }
}
```

### VS Code

Add this to `.vscode/mcp.json`:

```json
{
  "servers": {
    "edifabric": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@edifabric/mcp"],
      "env": { "EDIFABRIC_SERIAL": "YOUR_SERIAL" }
    }
  }
}
```

### OpenAI Codex

Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.edifabric]
command = "npx"
args = ["-y", "@edifabric/mcp"]
env = { EDIFABRIC_SERIAL = "YOUR_SERIAL" }
```

### Gemini CLI, Windsurf and others

Gemini CLI (`~/.gemini/settings.json`), Windsurf (`~/.codeium/windsurf/mcp_config.json`), Cline, and most other clients take the same `mcpServers` entry as Claude Desktop.

Other MCP clients use the same command, `npx -y @edifabric/mcp`, and the same environment variables.

## Command line

The package also installs `edifabric`, a command with the same operations as the tools, for terminals, scripts and CI pipelines. It needs Node.js 18 or later, and uses the same ediFabric Native library, license and models as the server, configured the same way.

```bash
npx edifabric validate claims.837 --snip 4    # or install it: npm install -g edifabric
```

The [`edifabric`](https://www.npmjs.com/package/edifabric) package on npm installs just this command, from `@edifabric/mcp`. `npm install -g @edifabric/mcp` installs it too, with the server.

| Command | What it does |
|---|---|
| `edifabric parse <files>` | Converts EDI to JSON, saved next to each file, or printed with `-o -`. `--typed-numbers` writes amounts and quantities as JSON numbers |
| `edifabric validate <files>` | Validates EDI, up to HIPAA SNIP level 4 with `--snip 4`. `--report` prints `text`, `json`, `junit` or `sarif` |
| `edifabric ack <files>` | Saves the 999, or the 997 with `--type 997`, and the TA1 when asked for |
| `edifabric build <file or folder>` | Converts JSON to EDI, or merges a folder of parts from `split`. `--models` builds by the models, as typed numbers need, and `--model <name>` by one model |
| `edifabric split <file>` | Splits by transaction set, or by a loop with `--split '<Splitter JSON>'` or `--segment CLM --depth 4 --loop 2300`, into JSON parts. `--edi` saves each transaction set as an EDI file instead |
| `edifabric spec <transaction> <version>` | Describes a transaction, one segment with `--segment`, or prints a JSON skeleton with `--skeleton` |
| `edifabric status` | Shows the license, where models come from and the native library |

`edifabric help <command>` lists a command's options. Every command takes `--serial`, `--map` and `--offline` in place of the environment variables, and `--json` for the result as JSON. `parse`, `validate`, `ack`, `build` and `split` take `--model-path <file>`, a custom model's JSON, such as a trading partner's implementation guide, used before the map and the online models. Arguments can be files, folders (`--recursive` for their subfolders), patterns such as `inbound/*.837`, or `-` for standard input.

```bash
# Split an 837P by claim (claims under the subscriber), drop some, and build the rest back into one file
edifabric split claims.837 --split '{"segment_id":"CLM","segment_depth":4,"loop_id":"2300"}' -o claims
edifabric build claims -o claims-out.837
edifabric validate claims-out.837
```

The exit code tells scripts what happened:

| Code | Meaning |
|---|---|
| 0 | Done, and every file is valid |
| 1 | `validate` found errors, or `ack` rejected a transaction set |
| 2 | Wrong command or options, or a splitter that matches nothing in the file |
| 3 | A license problem: the serial, token, plan or quota |
| 4 | No model for a transaction, or the spec wasn't found |
| 5 | A file wasn't found, already exists (add `--force`) or is too large |
| 6 | Anything else |

### Large files and many files

The tools read files of up to 50 MB. The command reads files of up to 2 GB, the most ediFabric Native reads at once, and streams those over 50 MB, or any file with `--stream`:

- `parse` writes the JSON as ediFabric Native makes it, so the JSON, which is about seven times the size of the EDI, is never held in memory. A 150 MB 837P parses to 1.1 GB of JSON.
- `validate` and `ack` keep only the report and the acknowledgment, and read just the segments with errors from the file.
- `build` of a JSON file writes the EDI a segment at a time, with `--update-counts` setting the trailer counts as it goes. ediFabric Native reads the whole JSON, so it needs memory for that.
- `split` splits the file a part at a time. `--edi` reads the whole file as text, so it isn't available for these files.

The summary of a streamed `parse` or `validate` comes from the file's envelopes, without the model each transaction set was read with.

`--jobs <n>` (`-j`) works on that many files at once in `parse`, `validate` and `ack`, and keeps the results in the order of the files.

```bash
edifabric validate inbound/ --recursive --snip 4 --jobs 4 --report junit -o results.xml
```

### In CI pipelines

In GitHub Actions, the [ediFabric EDI Validate](https://github.com/EdiFabric/edi-validate-action) action runs `edifabric validate` and shows each error on its line of the file, in pull requests and the job summary.

`edifabric validate --report sarif` writes errors that GitHub code scanning and editors show at the file and line, and `--report junit` writes a test report for CI dashboards. Keep the serial in a secret, not in the pipeline file. Build machines are often new on every run, and each new machine takes one of the plan's machines for the day, so on Developer keep the token cache between runs by pointing `EDIFABRIC_TOKEN_CACHE` at a cached folder. On Enterprise, set `EDIFABRIC_TOKEN` to an offline token, which makes no license calls.

```yaml
# GitHub Actions
- run: npx -y -p @edifabric/mcp edifabric validate edi/ --recursive --snip 4 --report sarif -o edi.sarif
  env:
    EDIFABRIC_SERIAL: ${{ secrets.EDIFABRIC_SERIAL }}
- uses: github/codeql-action/upload-sarif@v3
  if: always()
  with:
    sarif_file: edi.sarif
```

## Configuration

The server and the `edifabric` command read the same variables.

| Variable | What it does |
|---|---|
| `EDIFABRIC_SERIAL` | Your ediFabric serial. The default is the demo serial |
| `EDIFABRIC_TOKEN` | A token issued for you, for machines without internet access. See [Licensing and quotas](#licensing-and-quotas) |
| `EDIFABRIC_TOKEN_CACHE` | The folder for cached tokens, or `none` to keep them in memory only. The default is your user cache folder |
| `EDIFABRIC_ALLOWED_DIRS` | The folders the tools can read and write, separated by `;` on Windows and `:` elsewhere. Without it, the server uses the folders your MCP client shares, or your home folder |
| `EDIFABRIC_MAP` | A `map.json` with local or custom models. See [Models](#models) |
| `EDIFABRIC_OFFLINE` | Set to `true` to use only the models in `EDIFABRIC_MAP` |
| `EDIFABRIC_LIBRARY` | The path to the ediFabric Native library, if it isn't the one installed with the package |

## Models

Each transaction set is read and validated with a model for its type and version. By default, the server downloads the standard X12 and HIPAA models from EdiNation, which sends the transaction type and version, never the contents of your files.

To use local or custom models, such as ones you made in the [EDI Spec Builder](https://www.edifabric.com/spec-builder/index.html) and downloaded for ediFabric Native, list them in a `map.json` and set `EDIFABRIC_MAP` to it:

```json
{
  "default": "",
  "maps": {
    "837:005010X222A1": { "type": 1, "name": "model837P.json", "location": "." },
    "850:004010": { "type": 1, "name": "acme-850.json", "location": "models" }
  }
}
```

Each key is the transaction set and version from ST or GS. `location` is relative to the map file. Transactions that aren't in the map still use the online models, unless `EDIFABRIC_OFFLINE` is `true`.

For a model you need now and then, such as one trading partner's, give its file as `model_path` instead. It's used for that call only, before the map and the online models, for the transactions it describes, and the file must be in an allowed folder. `build_edi` takes the name of a model, its `Model`, as `model`: one from `model_path`, or one the map has under the key `transaction:model`, such as `"837:Partner837P"`.

`describe_spec` finds models the same way, so it describes your custom models too. It keeps the models it downloads in memory only, and never saves them.

## Licensing and quotas

How the license is checked depends on your plan. You don't have to choose: set `EDIFABRIC_SERIAL`, and `get_status` shows which applies.

| Plan | How it works |
|---|---|
| Community | Each tool call that reads or writes EDI is checked online and counts towards your quota, so the server needs internet access. It allows 250 operations a day; see [pricing](https://www.edifabric.com/pricing.html) |
| Developer | The server gets a token for this machine and saves it, so operations are checked locally and a restart needs no license call. It refreshes the token by itself. The plan covers up to 3 machines |
| Enterprise, Perpetual | The same, with a token that isn't limited to one machine |
| Issued token | Set `EDIFABRIC_TOKEN` to a token issued for you, such as for a Perpetual license or a site without internet access. The server makes no license calls. Without `EDIFABRIC_SERIAL` as well, it can only use the models in `EDIFABRIC_MAP` |

To upgrade, keep your serial if it stays the same, or set the new one in `EDIFABRIC_SERIAL`, and restart your MCP client. `describe_spec` and `get_status` don't read or write EDI, so they don't count as operations. `describe_spec` downloads models with your serial, as the other tools do.

This MCP server is open source under the MIT license. ediFabric Native, which it uses through the [`edifabric-x12`](https://www.npmjs.com/package/edifabric-x12) package for X12, is licensed under the [ediFabric EULA](https://www.edifabric.com/files/eula.pdf).

## Development

```bash
npm install
npm test
```

The tests need Node.js 22.9 or later, for `--env-file-if-exists`. They use the sample model in `test/fixtures` and need a serial with quota left. Put `EDIFABRIC_SERIAL=YOUR_SERIAL` in a `.env.local` file, which git ignores, or set the variable. They need ediFabric Native 120 or later: set `EDIFABRIC_LIBRARY` if the installed package has an older one. Set `EDIFABRIC_ONLINE_TESTS=1` to include the tests that download models online. To try the server interactively, run `npm run inspect`.

### Adding a format

Each EDI format has a module in `src/formats`, with its own ediFabric Native library and bindings package. To add one, such as EDIFACT with `edifabric-edifact-tools`, write a module with the same members as `src/formats/x12/index.js` and register it in `src/formats/index.js`. The tools, the command, licensing and models then work with it. Splitting uses Native's splitter through the format's library; `updateCounts`, `lineOf` and `describePart` are optional members that set the trailer counts after a merge, point SARIF reports at a line, and label split parts. Its library loads only when a file of that format is used, so the bindings package can be an optional dependency. `test/formats.test.js` shows a complete example with a stand-in library.
