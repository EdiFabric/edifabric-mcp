// The edifabric command: the same operations as the MCP tools, for terminals, scripts and CI pipelines.
// Files stay on this machine. Exit codes: see EXIT below.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { EdiError } from '../errors.js';
import { allFormats } from '../formats/index.js';
import { writeText } from '../files.js';
import { acknowledgeFile, buildFile, describeSpec, parseFile, splitFile, status, validateFile } from '../operations.js';
import { junitReport, sarifReport, textErrors } from './reports.js';

const { version } = createRequire(import.meta.url)('../../package.json');

/** The exit codes, so scripts and pipelines can tell what happened. */
export const EXIT = {
    ok: 0,
    invalid: 1,       // validate found errors, or ack rejected a transaction set
    usage: 2,         // wrong command or options
    license: 3,       // the serial, token, plan or quota
    model: 4,         // no model for a transaction, or the spec wasn't found
    file: 5,          // a file wasn't found, already exists or is too large
    failed: 6,        // anything else
};

const LICENSE_CODES = ['license', 'license_version', 'license_expired', 'license_machines', 'license_server_unreachable', 'quota', 'rate', 'no_connection'];
const MODEL_CODES = ['model_not_found', 'spec_not_found'];
const FILE_CODES = ['not_found', 'exists', 'too_large', 'path'];
const USAGE_CODES = ['split_config', 'split_no_match'];

const COMMON = {
    format: { type: 'string' },
    serial: { type: 'string' },
    map: { type: 'string' },
    offline: { type: 'boolean' },
    json: { type: 'boolean' },
    force: { type: 'boolean', short: 'f' },
    help: { type: 'boolean', short: 'h' },
};

const COMMANDS = {
    parse: {
        summary: 'Convert EDI files to JSON',
        usage: 'edifabric parse <file|folder|->... [-o <file|->] [--recursive]',
        options: { output: { type: 'string', short: 'o' }, recursive: { type: 'boolean', short: 'r' } },
        run: runParse,
    },
    validate: {
        summary: 'Validate EDI files, up to a HIPAA SNIP level',
        usage: 'edifabric validate <file|folder|->... [--snip 1-4] [--max-errors <n>] [--report text|json|junit|sarif] [-o <report file>] [--recursive]',
        options: {
            snip: { type: 'string' }, 'max-errors': { type: 'string' }, report: { type: 'string' },
            output: { type: 'string', short: 'o' }, recursive: { type: 'boolean', short: 'r' },
        },
        run: runValidate,
    },
    ack: {
        summary: 'Generate the 999 or 997 (and TA1) for EDI files',
        usage: 'edifabric ack <file|folder|->... [--type 999|997] [--rejected-only] [--no-ta1] [--snip 1-4] [-o <file|->]',
        options: {
            type: { type: 'string' }, 'rejected-only': { type: 'boolean' }, 'no-ta1': { type: 'boolean' },
            snip: { type: 'string' }, 'max-errors': { type: 'string' }, output: { type: 'string', short: 'o' }, recursive: { type: 'boolean', short: 'r' },
        },
        run: runAck,
    },
    build: {
        summary: 'Convert JSON, or a folder of split parts, to EDI',
        usage: 'edifabric build <json file|split folder|-> [-o <file|->] [--single-line] [--update-counts|--keep-counts]',
        options: {
            output: { type: 'string', short: 'o' }, 'single-line': { type: 'boolean' },
            'update-counts': { type: 'boolean' }, 'keep-counts': { type: 'boolean' },
        },
        run: runBuild,
    },
    split: {
        summary: 'Split EDI by transaction set or repeating loop into JSON parts',
        usage: 'edifabric split <file> [-o <folder>] (--split <json> | --segment <id> --depth <n> [--loop <id>] | --edi)',
        options: {
            output: { type: 'string', short: 'o' }, split: { type: 'string' }, segment: { type: 'string' },
            depth: { type: 'string' }, loop: { type: 'string' }, edi: { type: 'boolean' },
        },
        run: runSplit,
    },
    spec: {
        summary: 'Describe a transaction: its loops and segments, one segment, or a JSON skeleton',
        usage: 'edifabric spec <transaction> <version> [--segment <id>] [--skeleton] [-o <file>] [--depth <n>]',
        options: { segment: { type: 'string' }, skeleton: { type: 'boolean' }, output: { type: 'string', short: 'o' }, depth: { type: 'string' } },
        run: runSpec,
    },
    status: {
        summary: 'Show the license, where models come from, and the native library',
        usage: 'edifabric status',
        options: {},
        run: runStatus,
    },
};

/** Runs a command line and returns the exit code. io carries the streams and environment, so tests can supply their own. */
export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin, env: process.env }) {
    const [command, ...rest] = argv;
    if (!command || command === 'help' || command === '--help' || command === '-h') {
        const topic = command === 'help' ? COMMANDS[rest[0]] : null;
        io.stdout.write(topic ? commandHelp(rest[0], topic) : generalHelp());
        return EXIT.ok;
    }
    if (command === '--version' || command === '-v') {
        io.stdout.write(`${version}\n`);
        return EXIT.ok;
    }

    const spec = COMMANDS[command];
    if (!spec) {
        io.stderr.write(`edifabric: unknown command '${command}'. Run edifabric help.\n`);
        return EXIT.usage;
    }

    let args;
    try {
        args = parseArgs({ args: rest, options: { ...COMMON, ...spec.options }, allowPositionals: true, strict: true });
    } catch (error) {
        io.stderr.write(`edifabric ${command}: ${error.message}\n${spec.usage}\n`);
        return EXIT.usage;
    }
    if (args.values.help) {
        io.stdout.write(commandHelp(command, spec));
        return EXIT.ok;
    }

    applySettings(args.values, io);
    let code;
    try {
        code = await spec.run(args.values, args.positionals, io);
    } catch (error) {
        code = fail(command, error, io);
    }
    if (code !== EXIT.usage && !io.env.EDIFABRIC_SERIAL && !io.env.EDIFABRIC_TOKEN)
        io.stderr.write('edifabric: this used the demo serial, which has a small daily quota. Set EDIFABRIC_SERIAL or --serial to your own serial.\n');
    return code;
}

// --serial, --map and --offline take the place of the EDIFABRIC_* variables, before the engine reads them.
function applySettings(values, io) {
    if (values.serial)
        io.env.EDIFABRIC_SERIAL = values.serial;
    if (values.map)
        io.env.EDIFABRIC_MAP = path.resolve(values.map);
    if (values.offline)
        io.env.EDIFABRIC_OFFLINE = 'true';
}

function fail(command, error, io) {
    if (error instanceof UsageError) {
        io.stderr.write(`edifabric ${command}: ${error.message}\n${COMMANDS[command].usage}\n`);
        return EXIT.usage;
    }
    const message = error instanceof EdiError ? error.message : `Unexpected error: ${error.message}`;
    io.stderr.write(`edifabric ${command}: ${message}\n`);
    return exitCodeFor(error);
}

function exitCodeFor(error) {
    if (!(error instanceof EdiError))
        return EXIT.failed;
    if (LICENSE_CODES.includes(error.code))
        return EXIT.license;
    if (MODEL_CODES.includes(error.code))
        return EXIT.model;
    if (FILE_CODES.includes(error.code))
        return EXIT.file;
    if (USAGE_CODES.includes(error.code))
        return EXIT.usage;
    return EXIT.failed;
}

class UsageError extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// Commands

async function runParse(values, positionals, io) {
    const inputs = await expandInputs(positionals, values.recursive);
    if (inputs.length > 1 && values.output)
        throw new UsageError('-o takes one input. Without it, each JSON is saved next to its file.');

    const results = [];
    for (const input of inputs) {
        const source = await readInput(input, io);
        const result = await parseFile({
            input: source.path, edi: source.text, format: values.format, overwrite: values.force,
            output: values.output ? outputPath(values.output) : (source.stdin ? '-' : undefined),
            write: writer(io),
        });
        results.push({ input: source.label, ...result });
        if (!values.json && result.output_path !== '-')
            io.stdout.write(`${source.label} -> ${result.output_path} (${plural(result.transaction_count, 'transaction set')})\n`);
    }
    if (values.json)
        writeJson(io, results.length === 1 ? results[0] : results);
    return EXIT.ok;
}

async function runValidate(values, positionals, io) {
    const inputs = await expandInputs(positionals, values.recursive);
    const report = values.report || (values.json ? 'json' : 'text');
    if (!['text', 'json', 'junit', 'sarif'].includes(report))
        throw new UsageError('--report is text, json, junit or sarif.');

    const results = [];
    for (const input of inputs) {
        const source = await readInput(input, io);
        try {
            const edi = source.text ?? await fs.readFile(source.path, 'utf8').catch(() => undefined);
            const result = await validateFile({ input: source.path, edi, format: values.format, ...validationOptions(values) });
            // SARIF needs the text, to point each error at the line its segment is on.
            results.push({ file: source.label, edi, ...result });
        } catch (error) {
            // One file that can't be read doesn't stop the rest, as in a pipeline over a folder.
            if (!(error instanceof EdiError) || inputs.length === 1)
                throw error;
            results.push({ file: source.label, valid: false, error: error.message, error_count: 1, errors: [] });
        }
    }

    const text = {
        text: () => results.map((r) => textErrors(r)).join(''),
        json: () => `${JSON.stringify(results.map(({ edi, ...r }) => r), null, 2)}\n`,
        junit: () => junitReport(results),
        sarif: () => sarifReport(results, (r) => allFormats().find((f) => f.id === r.format)),
    }[report]();

    if (values.output)
        await writeText(path.resolve(values.output), text, true);
    else
        io.stdout.write(text);

    return results.every((r) => r.valid) ? EXIT.ok : EXIT.invalid;
}

async function runAck(values, positionals, io) {
    const inputs = await expandInputs(positionals, values.recursive);
    if (inputs.length > 1 && values.output)
        throw new UsageError('-o takes one input. Without it, each acknowledgment is saved next to its file.');

    const results = [];
    for (const input of inputs) {
        const source = await readInput(input, io);
        const result = await acknowledgeFile({
            input: source.path, edi: source.text, format: values.format, ack_type: values.type,
            include_accepted: !values['rejected-only'], suppress_ta1: Boolean(values['no-ta1']),
            ...validationOptions(values), overwrite: values.force,
            output: values.output ? outputPath(values.output) : (source.stdin ? '-' : undefined),
            write: writer(io),
        });
        results.push({ input: source.label, ...result });
        if (!values.json && result.output_path !== '-')
            io.stdout.write(`${source.label} -> ${result.output_path} (${result.ack_type}, ${result.valid ? 'accepted' : `${result.error_count} errors`})\n`);
    }
    if (values.json)
        writeJson(io, results.length === 1 ? results[0] : results);
    return results.every((r) => r.valid) ? EXIT.ok : EXIT.invalid;
}

async function runBuild(values, positionals, io) {
    const [input] = requireInputs(positionals, 1, 'a JSON file or a folder of split parts');
    if (values['update-counts'] && values['keep-counts'])
        throw new UsageError('Use --update-counts or --keep-counts, not both.');

    const source = input === '-' ? await readInput(input, io) : { path: path.resolve(input) };
    const result = await buildFile({
        input: source.path, json: source.text, format: values.format, overwrite: values.force,
        line_breaks: !values['single-line'],
        update_counts: values['update-counts'] ? true : values['keep-counts'] ? false : undefined,
        output: values.output ? outputPath(values.output) : (source.stdin ? '-' : undefined),
        write: writer(io),
    });
    if (values.json)
        writeJson(io, result);
    else if (result.output_path !== '-') {
        const merged = result.parts_merged ? `, ${plural(result.parts_merged, 'part')} merged` : '';
        io.stdout.write(`${input} -> ${result.output_path} (${result.segment_count} segments${merged}${result.counts_updated ? ', counts updated' : ''})\n`);
        for (const file of result.parts_missing || [])
            io.stderr.write(`  left out ${file}: it's listed in split.json but the file is gone\n`);
        for (const file of result.parts_ignored || [])
            io.stderr.write(`  ignored ${file}: it isn't listed in split.json\n`);
    }
    return EXIT.ok;
}

async function runSplit(values, positionals, io) {
    const [input] = requireInputs(positionals, 1, 'an EDI file');
    const split = splitOption(values);
    const result = await splitFile({
        input: path.resolve(input), format: values.format, split, overwrite: values.force,
        output_folder: values.output ? path.resolve(values.output) : undefined,
    });
    if (values.json)
        writeJson(io, result);
    else if (split)
        io.stdout.write(`${input} -> ${result.output_folder} (${result.part_count} parts by ${describeSplit(result.split)})\n`);
    else
        io.stdout.write(`${input} -> ${result.file_count} files\n${result.files.map((f) => `  ${f.path}\n`).join('')}`);
    return EXIT.ok;
}

async function runSpec(values, positionals, io) {
    const [transaction, version] = requireInputs(positionals, 2, 'a transaction and a version, such as 837P 005010X222A1');
    const result = await describeSpec({
        transaction, version, format: values.format, segment: values.segment,
        output: values.skeleton ? 'skeleton' : 'outline', output_path: values.output ? path.resolve(values.output) : undefined,
        max_depth: values.depth ? toInteger(values.depth, '--depth', 1, 12) : undefined, overwrite: values.force,
    });
    writeJson(io, values.skeleton && !values.output && !values.json ? result.skeleton : result);
    return EXIT.ok;
}

async function runStatus(values, positionals, io) {
    const formats = status();
    if (values.json) {
        writeJson(io, { formats });
        return EXIT.ok;
    }
    for (const format of formats) {
        io.stdout.write(`${format.format}\n`);
        for (const [key, value] of Object.entries(format))
            if (key !== 'format')
                io.stdout.write(`  ${key.replace(/_/g, ' ')}: ${Array.isArray(value) ? value.join(', ') || 'none' : value}\n`);
    }
    return formats.some((f) => f.problem || f.license_problem) ? EXIT.license : EXIT.ok;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function validationOptions(values) {
    return {
        ...(values.snip ? { snip_level: toInteger(values.snip, '--snip', 1, 4) } : {}),
        ...(values['max-errors'] ? { max_errors: toInteger(values['max-errors'], '--max-errors', 1, 1000) } : {}),
    };
}

// The splitter from --split '{...}', as EdiNation copies it, or from --segment, --depth and --loop. --edi keeps the
// split by transaction set into EDI files. Without any, the file is split by transaction set into JSON parts.
function splitOption(values) {
    if (values.edi) {
        if (values.split || values.segment)
            throw new UsageError('--edi splits by transaction set into EDI files, so it takes no splitter.');
        return null;
    }
    if (values.split) {
        try {
            const parsed = JSON.parse(values.split);
            return parsed.split && typeof parsed.split === 'object' ? parsed.split : parsed;
        } catch (error) {
            throw new UsageError(`--split must be JSON, such as '{"segment_id":"CLM","segment_depth":4,"loop_id":"2300"}': ${error.message}`);
        }
    }
    if (values.segment) {
        if (values.depth === undefined && values.segment.toUpperCase() !== 'ST')
            throw new UsageError('--segment needs --depth: the depth EdiNation shows in the segment\'s Splitter.');
        return { segment_id: values.segment, segment_depth: values.depth === undefined ? 0 : toInteger(values.depth, '--depth', 0, 100), loop_id: values.loop ?? null };
    }
    return { segment_id: 'ST', segment_depth: 0, loop_id: null };
}

function describeSplit(split) {
    return split.segment_id === 'ST' ? 'transaction set' : `${split.segment_id}${split.loop_id ? ` (loop ${split.loop_id})` : ''}`;
}

function toInteger(value, name, min, max) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max)
        throw new UsageError(`${name} must be a whole number from ${min} to ${max}.`);
    return number;
}

function requireInputs(positionals, count, what) {
    if (positionals.length < count)
        throw new UsageError(`Give ${what}.`);
    if (positionals.length > count)
        throw new UsageError(`Too many arguments: ${positionals.slice(count).join(' ')}.`);
    return positionals;
}

/**
 * The files to process: each argument is a file, a folder (its files, and with --recursive its subfolders'), a
 * pattern with * or ? in its last part (for shells that don't expand them, such as cmd), or - for standard input.
 */
async function expandInputs(positionals, recursive) {
    if (!positionals.length)
        throw new UsageError('Give at least one file, folder or -.');

    const inputs = [];
    for (const arg of positionals) {
        if (arg === '-') {
            inputs.push(arg);
            continue;
        }
        const full = path.resolve(arg);
        const base = path.basename(full);
        if (/[*?]/.test(base)) {
            const pattern = new RegExp(`^${base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
            const folder = path.dirname(full);
            const names = await fs.readdir(folder).catch(() => []);
            const matches = names.filter((n) => pattern.test(n)).sort().map((n) => path.join(folder, n));
            if (!matches.length)
                throw new EdiError(`No files match ${arg}.`, 'not_found');
            inputs.push(...matches);
            continue;
        }
        const stat = await fs.stat(full).catch(() => null);
        if (stat?.isDirectory())
            inputs.push(...await filesIn(full, recursive));
        else
            inputs.push(full);
    }
    return inputs;
}

async function filesIn(folder, recursive) {
    const files = [];
    for (const entry of (await fs.readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory() && recursive)
            files.push(...await filesIn(full, recursive));
        else if (entry.isFile() && !entry.name.startsWith('.'))
            files.push(full);
    }
    return files;
}

async function readInput(input, io) {
    if (input !== '-')
        return { path: input, label: path.relative(process.cwd(), input) || input };

    const chunks = [];
    for await (const chunk of io.stdin)
        chunks.push(Buffer.from(chunk));
    return { path: 'stdin', text: Buffer.concat(chunks).toString('utf8'), label: '-', stdin: true };
}

function outputPath(value) {
    return value === '-' ? '-' : path.resolve(value);
}

// Writes a file, or standard output for -.
function writer(io) {
    return async (target, text, overwrite) => {
        if (target === '-') {
            io.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
            return '-';
        }
        return writeText(target, text, overwrite);
    };
}

export function plural(count, noun) {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function writeJson(io, value) {
    io.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function generalHelp() {
    const width = Math.max(...Object.keys(COMMANDS).map((c) => c.length));
    return `edifabric ${version}: EDI tools for X12 and HIPAA, run locally with ediFabric Native. Files stay on this machine.

Usage: edifabric <command> [options]

${Object.entries(COMMANDS).map(([name, spec]) => `  ${name.padEnd(width)}  ${spec.summary}`).join('\n')}

Options for every command:
  --serial <serial>   Your serial, instead of EDIFABRIC_SERIAL. Without one, the demo serial is used.
  --map <file>        A model map for local or custom models, instead of EDIFABRIC_MAP.
  --offline           Don't download models: use the map only.
  --format <id>       The EDI format, instead of detecting it: ${allFormats().map((f) => f.id).join(', ')}.
  --json              Print the result as JSON.
  -f, --force         Replace output files that exist.

Exit codes: 0 done, 1 invalid EDI, 2 usage, 3 license, 4 no model, 5 file, 6 other.
Run edifabric help <command> for a command's options.
`;
}

function commandHelp(name, spec) {
    return `edifabric ${name}: ${spec.summary}\n\nUsage: ${spec.usage}\n\n${HELP_DETAILS[name] || ''}`;
}

const HELP_DETAILS = {
    parse: 'Saves each file\'s JSON next to it, with .json added, or to -o. Use - to read standard input, and -o - to print the JSON.\n',
    validate: `Validates each file, and exits with 1 if any has errors.
  --snip <1-4>        HIPAA SNIP level: 1 syntax, 2 limits and codes (default), 3 balancing, 4 situational rules.
  --max-errors <n>    Stop after this many errors in a file. The default is 100.
  --report <type>     text (default), json, junit for test reports, or sarif for code scanning and editors.
  -o <file>           Save the report to a file instead of printing it.
`,
    ack: `Saves each file's acknowledgment next to it, with .999 or .997 added, or to -o.
  --type 999|997      999 (default) for HIPAA, 997 for other X12.
  --rejected-only     Acknowledge only the rejected transaction sets.
  --no-ta1            Leave out the TA1 even if the interchange asks for one.
Exits with 1 if a transaction set was rejected.
`,
    build: `Converts JSON from parse, or a folder of parts from split, to EDI. A folder's parts are merged back where they came
from, in the order of its split.json, leaving out deleted parts, and the trailer counts are set to match.
  -o <file|->         Where to save the EDI. The default is the input with .edi.
  --single-line       Don't put each segment on its own line.
  --update-counts     Set SE01, GE01 and IEA01 to match the result. The default for a folder.
  --keep-counts       Write the counts as they are in the JSON. The default for a file.
`,
    split: `Splits a file with ediFabric Native by transaction set or by a repeating loop, such as the claims of an 837 or
the members of an 834, into a folder of JSON parts: part-000001.json and on, envelope.json with the rest of the file,
and split.json with where each part goes back. Edit or delete parts, then run build on the folder.
  -o <folder>         The default is a folder next to the file, with -split added.
  --split <json>      The splitter EdiNation copies from a segment: '{"segment_id":"CLM","segment_depth":4,"loop_id":"2300"}'.
  --segment <id>      Or give its parts: the segment, such as CLM,
  --depth <n>         its depth,
  --loop <id>         and its loop, such as 2300.
  --edi               Split by transaction set into EDI files instead, each with its own envelopes.
Without a splitter, the file is split by transaction set into JSON parts.
`,
    spec: `Prints the outline of a transaction's model: its loops and segments, with the JSON property names.
  --segment <id>      One segment's elements, types, lengths, codes and rules.
  --skeleton          A JSON skeleton to fill in and build. -o saves it to a file.
  --depth <n>         How many levels of loops the outline shows. The default is 6.
`,
    status: 'Shows the license and how it\'s checked, where models come from and the native library. Exits with 3 if there is a license problem.\n',
};
