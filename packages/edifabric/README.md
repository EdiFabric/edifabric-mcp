# edifabric

A command for EDI files, currently X12 and HIPAA, for terminals, scripts and CI pipelines. It validates up to HIPAA SNIP level 4, with reports as text, JSON, JUnit or SARIF; converts EDI to JSON and back; splits and merges files; and generates 997 and 999 acknowledgments. Files stay on your machine: it runs locally with ediFabric Native.

This package installs the `edifabric` command from [`@edifabric/mcp`](https://www.npmjs.com/package/@edifabric/mcp), the ediFabric MCP server, which has the same operations as tools for AI assistants.

```bash
npx edifabric validate claims.837 --snip 4
```

Or install it:

```bash
npm install -g edifabric
```

It needs [Node.js](https://nodejs.org) 18 or later, and runs on Windows x64, Linux x64 and arm64, and macOS on Apple silicon.

## Commands

| Command | What it does |
|---|---|
| `edifabric parse <files>` | Converts EDI to JSON, saved next to each file, or printed with `-o -` |
| `edifabric validate <files>` | Validates EDI, up to HIPAA SNIP level 4 with `--snip 4`. `--report` prints `text`, `json`, `junit` or `sarif` |
| `edifabric ack <files>` | Saves the 999, or the 997 with `--type 997`, and the TA1 when asked for |
| `edifabric build <file or folder>` | Converts JSON to EDI, or merges a folder of parts from `split` |
| `edifabric split <file>` | Splits by transaction set, or by a loop such as the claims of an 837, into JSON parts |
| `edifabric spec <transaction> <version>` | Describes a transaction, one segment with `--segment`, or prints a JSON skeleton with `--skeleton` |
| `edifabric status` | Shows the license, where models come from and the native library |

`edifabric help <command>` lists a command's options. Arguments can be files, folders (`--recursive` for their subfolders), patterns such as `inbound/*.837`, or `-` for standard input.

The exit code is 0 when every file is valid, 1 when `validate` finds errors or `ack` rejects a transaction set, and 2 to 6 for other problems, such as 3 for the license.

## Serial

Without a serial, the command uses the free demo serial, which has a small daily quota and isn't for production. Set `EDIFABRIC_SERIAL`, or pass `--serial`, with your own serial from [Your account](https://www.edifabric.com/docs/getting-started/your-account.html).

## More

- The [command line section](https://github.com/EdiFabric/edifabric-mcp#command-line) of the `@edifabric/mcp` README has every option, examples of splitting and merging, and how to run it in CI pipelines.
- In GitHub Actions, [ediFabric EDI Validate](https://github.com/EdiFabric/edi-validate-action) runs `edifabric validate` and shows the errors on the lines of the EDI files.

This command is open source under the MIT license. ediFabric Native, which it uses through the [`edifabric-x12`](https://www.npmjs.com/package/edifabric-x12) package, is licensed under the [ediFabric EULA](https://www.edifabric.com/files/eula.pdf).
