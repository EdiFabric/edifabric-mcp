# Changelog

The version is set in `package.json`; `npm version` copies it into `server.json`, the Claude Code and Cursor plugins, the Claude Desktop bundle and the Gemini CLI extension. See [RELEASING.md](RELEASING.md).

## 1.4.0

Changes to the `edifabric` command. The tools are unchanged.

- Large files: the command reads files of up to 2 GB, the most ediFabric Native reads at once, instead of 50 MB, and streams files over 50 MB, or any file with `--stream`. `parse` writes the JSON as it's made, `validate` and `ack` keep only the report, and `build` writes the EDI a segment at a time, setting the trailer counts as it goes with `--update-counts`. `split` splits such a file a part at a time. Standard input is read as bytes, with the same limit.
- `--jobs <n>` (`-j`) for `parse`, `validate` and `ack` works on that many files at once, in worker threads, which ediFabric Native 2.0.0 allows. Results keep the order of the files.
- `parse --typed-numbers`, and `build --models` and `build --model <name>`, as `typed_numbers`, `use_models` and `model` in the tools.
- `--model-path <file>` for `parse`, `validate`, `ack`, `build` and `split`, a custom model's JSON, as `model_path` in the tools. It's added to ediFabric Native once for the command. An invalid model exits with 4.
- `validate --report sarif` no longer keeps each file's text to find the line of each error.

## 1.3.0

- Uses `edifabric-x12` 2.0.0, with ediFabric Native 2.0.0. The online models now carry the rules of the HIPAA implementation guides, so `validate_edi`, `parse_edi`, `acknowledge_edi` and the `edifabric` command check them too, such as the patterns of a provider's NPI and ZIP code in an 837P. A file that passed before can now report errors, such as "Implementation pattern match failure" for a billing provider whose ZIP code has five digits instead of nine. The tools' arguments and output are unchanged.
- `parse_edi` takes `typed_numbers`, which writes the R and Nn data elements, such as amounts and quantities, as JSON numbers instead of strings, with an Nn's implied decimals: `10050` in an N2 is `100.50`.
- `build_edi` takes `use_models`, which builds each transaction by its model, as `parse_edi` finds it, and `model`, the name of the model to build every transaction by. A property name the model doesn't have is then an error that names it, such as "PatientControlNumbr_01 isn't an element of CLM_ClaimInformation", instead of being skipped, and typed numbers get their leading zeros and implied decimals back. It's off by default, so `build_edi` works as before; the Cloud server has it on by default.
- `parse_edi`, `validate_edi`, `acknowledge_edi`, `build_edi` and `split_edi` take `model_path`, a custom model's JSON file, such as a trading partner's implementation guide. It's used for that call only, before the map and the online models, and calls to ediFabric Native wait for each other while it's in use, so it never applies to another call.
- `split_edi` splits in a session of its own. Before, two splits at the same time shared ediFabric Native's one splitter, and the second could stop the first.
- The test files have the valid NPI and nine-digit ZIP codes of the sample claims, so they stay valid with the online models.
- The README links the server's listing on Glama, and says that on Linux ediFabric Native needs ICU (`libicu`), which slim container images may leave out.
- `llms-install.md`, the steps an AI agent such as Cline follows to set up the server.
- The `edifabric` command has its own npm package, [`edifabric`](https://www.npmjs.com/package/edifabric), in `packages/edifabric`, so `npx edifabric` runs it. It depends on `@edifabric/mcp` 1.x, so it needs a new version only when that range changes.
- The README links the GitHub Action [ediFabric EDI Validate](https://github.com/EdiFabric/edi-validate-action), which runs `edifabric validate` in GitHub Actions.

## 1.2.0

- `split_edi` takes an optional splitter, `split` (`segment_id`, `segment_depth`, `loop_id`, as EdiNation copies it from a segment's Splitter), and then splits the file with ediFabric Native's splitter by transaction set or by a repeating loop, such as the claims of an 837. Each part is saved as JSON, `part-000001.json` and on, with `envelope.json` for the rest of the file and `split.json` listing where each part goes back. Without `split`, it saves each transaction set as its own EDI file, as before.
- `build_edi` takes a folder of parts from `split_edi` as `input_path`, merges the parts back in the order of `split.json`, leaving out deleted ones, and sets the trailer counts (`SE01`, `GE01`, `IEA01`) to match. The new `update_counts` option does the same for a JSON file.
- A command, `edifabric`, with the same operations as the tools: `parse`, `validate`, `ack`, `build`, `split`, `spec` and `status`. It takes files, folders, patterns and standard input, reports validation errors as text, JSON, JUnit or SARIF, and exits with codes that scripts and CI pipelines can act on.

## 1.1.1

- Uses `edifabric-x12` 1.2.3, which keeps ediFabric Native loaded until the process ends on Linux and macOS. Before, the library could be unloaded while Node shut down and its runtime threads still ran, which now and then crashed the process (SIGSEGV) after the work was done.
- The descriptions of `build_edi`, `describe_spec` and `get_status` no longer tell the assistant which tool to call next; that guidance is in the server's instructions. Directories ask for tool descriptions without instructions about other tools.
- A Cursor plugin (`.cursor-plugin/plugin.json` and `mcp.json`) and a Gemini CLI extension (`gemini-extension.json`), both running the server with `npx`. `npm version` keeps their versions in step.
- Made-up sample files in `samples/`: 837P claims (valid, with an error, and a batch of two) and an 850 purchase order.
- The README links the Cloud server's listing in Claude's directory, and says how to install the server in Gemini CLI.

## 1.1.0

- The MCP Registry entry lists the Cloud server, **ediFabric EDI Toolkit Cloud** at `https://mcp.edifabric.com/mcp`, alongside the npm package. Clients sign in with OAuth (an ediFabric account) or send a serial in `Ocp-Apim-Subscription-Key`.
- The README says what the local and Cloud servers are, and how to connect to the Cloud server.
- The Claude Desktop bundle has the ediFabric icon (`"icon"` in its manifest), so Claude shows it for the extension instead of the generic one.
- The server introduces itself with the title "ediFabric EDI Toolkit" and the same icon (`serverInfo.icons`), for clients that show them. Its name, tools and arguments are unchanged.

## 1.0.1

- The Claude Code plugin passes its settings as `CLAUDE_PLUGIN_OPTION_SERIAL` and `CLAUDE_PLUGIN_OPTION_ALLOWED_FOLDER`, the names the Claude plugin directory accepts. The server reads them in place of `EDIFABRIC_SERIAL` and `EDIFABRIC_ALLOWED_DIRS`; an empty setting leaves those as they are.
- The plugin has an icon for the Claude plugin directory.
- The README says how to open the `.mcpb` bundle in Claude Desktop.

## 1.0.0

First public release, on npm as `@edifabric/mcp`, in the MCP Registry as `com.edifabric/edifabric-mcp`, as a Claude Code plugin, and as a Claude Desktop bundle (`.mcpb`).

- Tools: `parse_edi`, `validate_edi`, `acknowledge_edi`, `build_edi`, `split_edi`, `describe_spec` and `get_status`, for X12 and HIPAA.
- `describe_spec` reads the same model as parsing: a local or custom model from `EDIFABRIC_MAP`, otherwise the standard model downloaded with the serial. It returns an outline, one segment's elements, codes and syntax rules, or a JSON skeleton for `build_edi`.
- Uses ediFabric Native 1.2.2 through the `edifabric-x12` package, which also runs under Node.js on Linux.
