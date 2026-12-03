# Installing the ediFabric MCP server

These steps are for an AI agent, such as Cline, that sets up the server for a user.

## Requirements

- Node.js 18 or later (`node --version`).
- Windows x64, Linux x64 or arm64, or macOS on Apple silicon.
- On Linux, ICU (`libicu`), which most distributions have. Slim container images may not; install it there, such as `apt-get install -y libicu76` on Debian 13.

Nothing needs to be cloned or built: the server runs from npm with `npx -y @edifabric/mcp`.

## Ask the user

1. **Their ediFabric serial.** It's optional: without it, the server uses the free demo serial, which has a small daily quota and isn't for production. A user with an ediFabric account finds the serial under [Your account](https://www.edifabric.com/docs/getting-started/your-account.html).
2. **The folder with their EDI files.** The tools can only read and write files in the allowed folders. Without it, the server uses the folders the client shares, or the user's home folder. Separate several folders with `;` on Windows and `:` elsewhere.

## Add the server

Add this entry under `mcpServers` in Cline's MCP settings file, `cline_mcp_settings.json`, keeping any servers already there:

```json
{
  "mcpServers": {
    "edifabric": {
      "command": "npx",
      "args": ["-y", "@edifabric/mcp"],
      "env": {
        "EDIFABRIC_SERIAL": "YOUR_SERIAL",
        "EDIFABRIC_ALLOWED_DIRS": "/path/to/edi"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

- Replace `YOUR_SERIAL` with the user's serial, or leave out `EDIFABRIC_SERIAL` to use the demo serial.
- Replace `/path/to/edi` with the user's folder, such as `C:\\EDI` on Windows (with the backslashes escaped in JSON), or leave out `EDIFABRIC_ALLOWED_DIRS`.
- If `npx` isn't found on Windows, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "@edifabric/mcp"]`.

## Check it

Call `get_status`. It shows the license and how it's checked, where models come from, and the allowed folders. Then try a sample file from the repository's `samples/` folder, copied into an allowed folder, with `validate_edi`.

The tools are `parse_edi`, `validate_edi`, `acknowledge_edi`, `build_edi`, `split_edi`, `describe_spec` and `get_status`. The [README](README.md) describes each one, and the other settings, such as `EDIFABRIC_MAP` for custom models.

## Or use the hosted server

If the user can't run Node.js, the same tools are hosted at `https://mcp.edifabric.com/mcp` (Streamable HTTP). Clients sign in with OAuth and an ediFabric account, or send a serial in the `Ocp-Apim-Subscription-Key` header. The assistant sends the EDI as text, up to 60,000 characters a call, rather than reading files from disk.
