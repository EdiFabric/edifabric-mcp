import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { AllowedFolders } from './files.js';
import { registerTools } from './tools.js';

const { version } = createRequire(import.meta.url)('../package.json');

const INSTRUCTIONS = `Tools for EDI files, currently X12 and HIPAA, run locally with ediFabric Native. Files stay on this machine.
- To read or check a file: validate_edi, then parse_edi for the JSON.
- To create EDI: describe_spec with output skeleton, fill in the JSON (describe_spec with segment gives each segment's elements and codes), build_edi, then validate_edi on the result.
- To change EDI: parse_edi, edit the JSON, build_edi, then validate_edi.
- To answer a trading partner: acknowledge_edi (999 for HIPAA, 997 otherwise).
- To work on part of a file, such as some claims of an 837: split_edi with a splitter, edit or delete the JSON parts, then build_edi with the folder, then validate_edi.
Paths must be inside the allowed folders; get_status lists them.`;

// The title and icon MCP clients show for the server. The Cloud server, at https://mcp.edifabric.com/mcp, is
// "ediFabric EDI Toolkit Cloud". The icon is the plugin's, served from this repository.
const TITLE = 'ediFabric EDI Toolkit';
const ICON = 'https://raw.githubusercontent.com/EdiFabric/edifabric-mcp/main/.claude-plugin/icon.png';

export function createServer(env = process.env) {
    const server = new McpServer(
        { name: 'edifabric-mcp', title: TITLE, version, icons: [{ src: ICON, mimeType: 'image/png', sizes: ['1024x1024'] }] },
        { instructions: INSTRUCTIONS });
    const folders = new AllowedFolders(env);

    // Use the folders the client shares, when it supports roots and none are set in EDIFABRIC_ALLOWED_DIRS.
    const refreshRoots = async () => {
        if (!server.server.getClientCapabilities()?.roots)
            return;
        try {
            const { roots } = await server.server.listRoots();
            folders.setClientRoots(roots);
        } catch {
            // Keep the folders from before.
        }
    };
    server.server.oninitialized = refreshRoots;
    server.server.setNotificationHandler(RootsListChangedNotificationSchema, refreshRoots);

    registerTools(server, folders);
    return { server, folders };
}
