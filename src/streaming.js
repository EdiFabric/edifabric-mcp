// Operations for large files, used by the edifabric command. The EDI or JSON is read into a buffer, never a string,
// and what ediFabric Native makes is written as it's made, so the JSON of a large file is never held in memory.
// Native reads each input whole, so a file must still fit in memory, and be under its limit of 2 GB.
import fs from 'node:fs';
import path from 'node:path';
import { EdiError } from './errors.js';
import { getEngine } from './native.js';
import { chooseFormat, chooseFormatForJson } from './formats/index.js';
import { besideInput, writeText } from './files.js';

/** Files above this size are streamed. Smaller ones are read as text, as the MCP tools read them. */
export const STREAM_FROM_BYTES = 50 * 1024 * 1024;

/** The most ediFabric Native reads at once: its input length is a 32-bit integer. */
export const MAX_NATIVE_BYTES = 2 ** 31 - 1;

// How much of the end of the output validate and ack keep, for the report after the JSON. The report holds at most
// max_errors errors, and an acknowledgment has a few segments for each transaction set.
const REPORT_WINDOW_BYTES = 128 * 1024 * 1024;

/** The size of a file, or the error for a missing one. */
export async function sizeOf(fullPath) {
    let stat;
    try {
        stat = await fs.promises.stat(fullPath);
    } catch {
        throw new EdiError(`File not found: ${fullPath}`, 'not_found');
    }
    if (!stat.isFile())
        throw new EdiError(`Not a file: ${fullPath}`, 'not_found');
    return stat.size;
}

/** Reads a file into a buffer, up to ediFabric Native's limit. */
export async function readBuffer(fullPath) {
    if (await sizeOf(fullPath) > MAX_NATIVE_BYTES)
        throw new EdiError(`${fullPath} is larger than 2 GB, the most ediFabric Native reads at once.`, 'too_large');
    return fs.promises.readFile(fullPath);
}

/** Checks a buffer read from standard input against ediFabric Native's limit. */
export function checkSize(buffer, label) {
    if (buffer.length > MAX_NATIVE_BYTES)
        throw new EdiError(`${label} is larger than 2 GB, the most ediFabric Native reads at once.`, 'too_large');
    return buffer;
}

/**
 * Where streamed output goes: a file, which it refuses to replace unless overwrite is set, or standard output for -.
 * sink is what parseStream takes: a file descriptor, or a function given each block.
 */
async function openOutput(target, overwrite, stdout) {
    if (target === '-') {
        return {
            path: '-',
            sink: (block) => { stdout.write(Buffer.from(block)); },
            write: (text) => { stdout.write(text); },
            close() {},
            discard() {},
        };
    }
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    let fd;
    try {
        fd = fs.openSync(target, overwrite ? 'w' : 'wx');
    } catch (error) {
        if (error.code === 'EEXIST')
            throw new EdiError(`${target} already exists. Set overwrite to true to replace it, or choose another output path.`, 'exists');
        throw error;
    }
    return {
        path: target,
        sink: fd,
        write: (text) => { fs.writeSync(fd, text); },
        close: () => fs.closeSync(fd),
        // A failed operation leaves no partial file behind.
        discard() {
            try {
                fs.closeSync(fd);
            } catch {
                // Closed already.
            }
            fs.rmSync(target, { force: true });
        },
    };
}

/**
 * Parses in the given mode and returns the report that follows the JSON, keeping only the end of the output, so the
 * JSON itself is dropped as it's made.
 */
function reportOf(engine, edi, mode, config) {
    const blocks = [];
    let kept = 0;
    let dropped = 0;
    const sink = (block) => {
        const copy = Buffer.from(block);
        blocks.push(copy);
        kept += copy.length;
        while (blocks.length > 1 && kept - blocks[0].length >= REPORT_WINDOW_BYTES) {
            kept -= blocks[0].length;
            dropped += blocks.shift().length;
        }
    };
    const { length, offset } = engine.parseStream(edi, sink, mode, config);
    if (Number(offset) < dropped)
        throw new EdiError(`The report is larger than ${REPORT_WINDOW_BYTES / 1024 / 1024} MB. Lower --max-errors.`, 'too_large');
    const tail = Buffer.concat(blocks, kept);
    return JSON.parse(tail.toString('utf8', Number(offset) - dropped, Number(length) - dropped));
}

/** EDI to JSON, written to output (by default the input path with .json added) as it's made. */
export async function parseStreamed({ input, edi, output, format, typed_numbers = false, overwrite = false, stdout = process.stdout }) {
    const chosen = chooseFormat(format, edi);
    const engine = getEngine(chosen);
    const out = await openOutput(output || besideInput(input, '.json'), overwrite, stdout);
    try {
        engine.parseStream(edi, out.sink, engine.ParseMode.JSON, typed_numbers ? { json: { typed_numbers: true } } : null);
        out.close();
    } catch (error) {
        out.discard();
        throw error;
    }
    if (out.path === '-')
        stdout.write('\n');
    return {
        format: chosen.id,
        output_path: out.path,
        streamed: true,
        ...(typed_numbers ? { typed_numbers: true } : {}),
        ...chosen.summarizeRaw(edi),
    };
}

/** Validates a large file up to a SNIP level. With lines, each error gets the line its segment starts on. */
export async function validateStreamed({ input, edi, format, snip_level = 2, max_errors = 100, lines = false }) {
    void input;
    const chosen = chooseFormat(format, edi);
    const engine = getEngine(chosen);
    const report = reportOf(engine, edi, engine.ParseMode.JSON_VALIDATE, chosen.validateConfig({ snip_level, max_errors }));
    const described = chosen.describeErrors(report, edi);
    if (lines) {
        const found = chosen.linesAt(edi, described.errors.map((e) => e.segment_position));
        for (const error of described.errors)
            error.line = found.get(error.segment_position) ?? 1;
    }
    return { format: chosen.id, streamed: true, ...described, ...chosen.summarizeRaw(edi) };
}

/** Validates a large file and saves its acknowledgment, as acknowledgeFile does. */
export async function acknowledgeStreamed({ input, edi, output, format, ack_type, include_accepted = true, suppress_ta1 = false,
    snip_level = 2, max_errors = 100, overwrite = false, write = writeText }) {
    const chosen = chooseFormat(format, edi);
    const ack = chosen.acknowledgment;
    if (!ack)
        throw new EdiError(`Acknowledgments aren't available for ${chosen.name} yet.`, 'not_available');
    const type = ack_type || ack.defaultType;
    if (!ack.types.includes(type))
        throw new EdiError(`${chosen.name} acknowledgments can be ${ack.types.join(' or ')}.`, 'not_available');

    const engine = getEngine(chosen);
    const config = { ...chosen.validateConfig({ snip_level, max_errors }), ...ack.config({ ack_type: type, include_accepted, suppress_ta1 }) };
    const report = reportOf(engine, edi, engine.ParseMode.JSON_VALIDATE_ACK, config);
    if (!report.ack)
        throw new EdiError('No acknowledgment was generated. Set include_accepted to true to acknowledge a file without errors.', 'no_ack');

    const saved = await write(output || besideInput(input, `.${type}`), report.ack, overwrite);
    return { format: chosen.id, output_path: saved, ack_type: type, streamed: true, ...chosen.describeErrors(report, edi) };
}

/**
 * JSON to EDI, a segment at a time, written as it's made. With update_counts, the trailer counts are set as the
 * segments pass. With use_models or a model, it's built by the models, as buildFile does.
 */
export async function buildStreamed({ input, json, output, format, line_breaks = true, update_counts = false, use_models = false, model,
    overwrite = false, stdout = process.stdout }) {
    const chosen = chooseFormatForJson(format, json.toString('utf8', 0, Math.min(json.length, 4096)));
    const engine = getEngine(chosen);
    const models = Boolean(use_models || model);
    const count = update_counts ? chosen.countingSegments() : (segment) => segment;
    const out = await openOutput(output || defaultBuildOutput(input, chosen), overwrite, stdout);
    const pending = [];
    let size = 0;
    let segments = 0;
    const flush = () => {
        if (pending.length)
            out.write(pending.join(''));
        pending.length = 0;
        size = 0;
    };
    try {
        for (const segment of engine.merge(json, { models, model })) {
            const text = count(segment) + (line_breaks ? '\n' : '');
            pending.push(text);
            size += text.length;
            segments++;
            if (size >= 1024 * 1024)
                flush();
        }
        flush();
        out.close();
    } catch (error) {
        out.discard();
        throw error;
    }
    return {
        format: chosen.id,
        output_path: out.path,
        segment_count: segments,
        streamed: true,
        ...(update_counts ? { counts_updated: true } : {}),
        ...(models ? { built_by_models: true } : {}),
    };
}

function defaultBuildOutput(input, format) {
    return input.replace(/\.json$/i, '') + `.${format.fileExtension}`;
}
