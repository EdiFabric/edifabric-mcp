// The MCP tools. They work on files, so EDI never has to pass through the conversation.
// Everything specific to an EDI format is in its module, in formats/.
import { z } from 'zod';
import { EdiError } from './errors.js';
import { allFormats } from './formats/index.js';
import { acknowledgeFile, buildFile, describeSpec, parseFile, splitFile, status, validateFile } from './operations.js';

const overwrite = z.boolean().default(false).describe('Replace the output file if it already exists.');
const modelPath = z.string().optional().describe('A custom model\'s JSON file, such as a trading partner\'s implementation guide exported from EdiNation. '
    + 'It\'s used for this call only, before the map file and the standard models, for the transactions it describes.');

function result(value) {
    return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

function failure(error) {
    const message = error instanceof EdiError ? error.message : `Unexpected error: ${error.message}`;
    return { isError: true, content: [{ type: 'text', text: message }] };
}

// Every tool reports problems as tool errors, which the assistant can read and act on.
function handler(fn) {
    return async (args) => {
        try {
            return result(await fn(args));
        } catch (error) {
            return failure(error);
        }
    };
}

function enumOf(values) {
    return z.enum([values[0], ...values.slice(1)]);
}

export function registerTools(server, folders) {
    const formats = allFormats();
    const names = formats.map((f) => f.name).join(', ');
    const ids = formats.map((f) => f.id);
    const formatOption = enumOf(ids).optional().describe('The EDI format. The default is to detect it from the file.');

    const validationOptions = {
        snip_level: z.number().int().min(1).max(4).default(2)
            .describe('HIPAA SNIP level: 1 syntax, 2 limits and codes, 3 balancing, 4 situational rules. The default is 2.'),
        max_errors: z.number().int().min(1).max(1000).default(100)
            .describe('Stop after this many errors.'),
    };

    server.registerTool('parse_edi', {
        title: 'Convert EDI to JSON',
        description: `Converts an EDI file (${names}, including HIPAA) to JSON and saves it to a file. Returns a summary of its contents. `
            + 'The JSON uses the same property names as describe_spec, and build_edi converts it back.',
        inputSchema: {
            input_path: z.string().describe('The EDI file to convert.'),
            output_path: z.string().optional().describe('Where to save the JSON. The default is the input path with .json added.'),
            format: formatOption,
            typed_numbers: z.boolean().default(false).describe('Write numeric data elements, such as amounts and quantities, as JSON numbers instead of strings, '
                + 'with their implied decimals: 10050 in an N2 element is 100.50. Build such JSON back with use_models set to true.'),
            model_path: modelPath,
            overwrite,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, handler(async ({ input_path, output_path, model_path, ...options }) => parseFile({
        input: folders.resolve(input_path),
        output: output_path ? folders.resolve(output_path) : undefined,
        model_path: model_path ? folders.resolve(model_path) : undefined,
        ...options,
    })));

    server.registerTool('validate_edi', {
        title: 'Validate EDI',
        description: `Validates an EDI file (${names}, including HIPAA) against its implementation guide, up to the chosen SNIP level. `
            + 'Returns each error with the text of the segment, and its segment and element position. Doesn\'t write any files.',
        inputSchema: {
            input_path: z.string().describe('The EDI file to validate.'),
            format: formatOption,
            ...validationOptions,
            model_path: modelPath,
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
    }, handler(async ({ input_path, model_path, ...options }) => validateFile({
        input: folders.resolve(input_path),
        model_path: model_path ? folders.resolve(model_path) : undefined,
        ...options,
    })));

    const ackFormats = formats.filter((f) => f.acknowledgment);
    server.registerTool('acknowledge_edi', {
        title: 'Generate an acknowledgment',
        description: 'Validates an EDI file and saves the acknowledgment for it. For X12: a 999 by default, or a 997, '
            + 'with a TA1 when the interchange asks for one. Returns the validation errors too.',
        inputSchema: {
            input_path: z.string().describe('The EDI file to acknowledge.'),
            output_path: z.string().optional().describe('Where to save the acknowledgment. The default is the input path with the acknowledgment type added.'),
            format: formatOption,
            ack_type: enumOf([...new Set(ackFormats.flatMap((f) => f.acknowledgment.types))]).optional().describe('The acknowledgment. For X12, 999 for HIPAA and 997 for other X12. The default is 999.'),
            include_accepted: z.boolean().default(true).describe('Acknowledge accepted transaction sets as well as rejected ones.'),
            suppress_ta1: z.boolean().default(false).describe('X12: leave out the TA1 even if the interchange asks for one.'),
            ...validationOptions,
            model_path: modelPath,
            overwrite,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, handler(async ({ input_path, output_path, model_path, ...options }) => acknowledgeFile({
        input: folders.resolve(input_path),
        output: output_path ? folders.resolve(output_path) : undefined,
        model_path: model_path ? folders.resolve(model_path) : undefined,
        ...options,
    })));

    server.registerTool('build_edi', {
        title: 'Convert JSON to EDI',
        description: 'Converts EDI JSON, in the format parse_edi produces and describe_spec describes, to an EDI file. '
            + 'The input can also be a folder of parts from split_edi: they are merged back into their interchange first, in the order of its split.json, '
            + 'leaving out the parts that were deleted, and the trailer counts are set to match. '
            + 'Otherwise the segments are written as they are in the JSON, including the trailer segments, whose counts must be correct. The result isn\'t validated. '
            + 'With use_models, each transaction is built by its model, as parse_edi finds it: a property name the model doesn\'t have is an error that names it, instead of being skipped.',
        inputSchema: {
            input_path: z.string().describe('The JSON file, one interchange or an array of them, or a folder of parts from split_edi.'),
            output_path: z.string().describe('Where to save the EDI file.'),
            format: enumOf(ids).optional().describe('The EDI format. The default is to detect it from the JSON.'),
            line_breaks: z.boolean().default(true).describe('Put each segment on its own line.'),
            update_counts: z.boolean().optional().describe('Set the trailer counts, such as SE01, GE01 and IEA01, to match the result. The default is true for a folder of parts and false for a file.'),
            use_models: z.boolean().default(false).describe('Build each transaction by its model, found from its ST and the GS and ISA it\'s in. '
                + 'Needed for JSON parsed with typed_numbers, whose leading zeros and implied decimals it restores. A model or model_path turns it on.'),
            model: z.string().optional().describe('The name of the model to build every transaction by, instead of finding each one\'s model: the Model of the model in model_path, or of one the map file has under the key transaction:model, such as 837:Partner837P.'),
            model_path: modelPath,
            overwrite,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, handler(async ({ input_path, output_path, model_path, ...options }) => buildFile({
        input: folders.resolve(input_path),
        output: folders.resolve(output_path),
        model_path: model_path ? folders.resolve(model_path) : undefined,
        ...options,
    })));

    server.registerTool('split_edi', {
        title: 'Split EDI into transactions or loops',
        description: 'Splits an EDI file. Without split, it saves each transaction set as its own EDI file, keeping the original envelopes, with their counts set to 1. '
            + 'With split, ediFabric Native splits the file by transaction set or by a repeating loop, such as the claims of an 837 or the members of an 834, '
            + 'and saves each one as a JSON file, part-000001.json and on, in output_folder, with envelope.json for the rest of the file and split.json listing where each part goes back. '
            + 'Edit or delete parts, then build_edi with the folder as input_path to get one EDI file back.',
        inputSchema: {
            input_path: z.string().describe('The EDI file to split.'),
            output_folder: z.string().optional().describe('Where to save the files. The default is a folder next to the input, named after it.'),
            format: formatOption,
            split: z.object({
                segment_id: z.string().describe('ST to split by transaction set, or the first segment of the repeating loop, such as CLM for the 2300 loop of an 837.'),
                segment_depth: z.coerce.number().int().min(0).optional().describe('The depth of that segment in the file\'s structure. EdiNation shows it in the segment\'s Splitter. Not needed for ST, which is 0.'),
                loop_id: z.string().nullable().optional().describe('The loop the segment starts, such as 2300. EdiNation shows it in the segment\'s Splitter.'),
            }).optional().describe('The splitter, as EdiNation copies it from the Splitter of a segment: { segment_id, segment_depth, loop_id }. '
                + 'For example { "segment_id": "CLM", "segment_depth": 4, "loop_id": "2300" } for the claims of an 837P under the subscriber (2000B); under a patient (2000C), they are at depth 5.'),
            model_path: modelPath,
            overwrite,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, handler(async ({ input_path, output_folder, model_path, ...options }) => splitFile({
        input: folders.resolve(input_path),
        output_folder: output_folder ? folders.resolve(output_folder) : undefined,
        model_path: model_path ? folders.resolve(model_path) : undefined,
        ...options,
    })));

    server.registerTool('describe_spec', {
        title: 'Describe a transaction',
        description: `Describes a transaction (${names}, including HIPAA) from the model parse_edi and build_edi use: a local or custom model `
            + 'in the map file, otherwise the standard model. The outline lists its loops and segments with the JSON property names. '
            + 'Give segment for one segment\'s elements, types, lengths, codes and syntax rules. Set output to skeleton for a JSON skeleton of the transaction, in the format build_edi converts.',
        inputSchema: {
            // Assistants sometimes send 850 or 004010 as numbers, so both are accepted.
            transaction: z.coerce.string().describe('The transaction, such as 850, 856, 837P, 837I or 835.'),
            version: z.coerce.string().describe('The version: 004010 or 005010 for X12, or a HIPAA version such as 005010X222A1.'),
            format: enumOf(ids).default(ids[0]).describe('The EDI format.'),
            segment: z.string().optional().describe('A segment property name from the outline, such as BHT_BeginningOfHierarchicalTransaction, or a segment ID such as BEG.'),
            output: z.enum(['outline', 'skeleton']).default('outline')
                .describe('outline: the loops and segments. skeleton: an interchange with the required loops, segments and elements, with empty values to fill in.'),
            output_path: z.string().optional().describe('Skeleton only: save it to this file instead of returning it.'),
            max_depth: z.number().int().min(1).max(12).default(6).describe('How many levels of loops the outline shows.'),
            overwrite,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, handler(async ({ output_path, ...options }) => describeSpec({
        ...options,
        output_path: output_path ? folders.resolve(output_path) : undefined,
    })));

    server.registerTool('get_status', {
        title: 'Check the ediFabric setup',
        description: 'Shows the license and how it\'s checked, where models come from and which folders the tools can use.',
        inputSchema: {},
        annotations: { readOnlyHint: true, openWorldHint: false },
    }, handler(async () => ({ formats: status(), allowed_folders: folders.folders })));
}
