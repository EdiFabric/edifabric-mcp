// The work for one input of parse, validate and ack, shared by the command and its worker threads (--jobs).
// A file above STREAM_FROM_BYTES, or any file with --stream, is read into a buffer and streamed; others are read as
// text, as the MCP tools read them.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { EdiError } from '../errors.js';
import { getFormat } from '../formats/index.js';
import { writeText } from '../files.js';
import { acknowledgeFile, parseFile, validateFile } from '../operations.js';
import {
    STREAM_FROM_BYTES, acknowledgeStreamed, checkSize, parseStreamed, readBuffer, sizeOf, validateStreamed,
} from '../streaming.js';

export class UsageError extends Error {}

export function toInteger(value, name, min, max) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max)
        throw new UsageError(`${name} must be a whole number from ${min} to ${max}.`);
    return number;
}

export function validationOptions(values) {
    return {
        ...(values.snip ? { snip_level: toInteger(values.snip, '--snip', 1, 4) } : {}),
        ...(values['max-errors'] ? { max_errors: toInteger(values['max-errors'], '--max-errors', 1, 1000) } : {}),
    };
}

export function outputPath(value) {
    return value === '-' ? '-' : path.resolve(value);
}

// Writes a file, or standard output for -.
export function writer(io) {
    return async (target, text, overwrite) => {
        if (target === '-') {
            io.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
            return '-';
        }
        return writeText(target, text, overwrite);
    };
}

export function labelOf(input) {
    return input === '-' ? '-' : path.relative(process.cwd(), input) || input;
}

/** Reads standard input, or decides how to read a file: as text by the operation, or into a buffer to stream it. */
export async function loadSource(input, values, stdin) {
    if (input === '-') {
        const chunks = [];
        for await (const chunk of stdin)
            chunks.push(Buffer.from(chunk));
        const buffer = checkSize(Buffer.concat(chunks), 'Standard input');
        const streamed = Boolean(values.stream) || buffer.length > STREAM_FROM_BYTES;
        return { path: 'stdin', label: '-', stdin: true, streamed, ...(streamed ? { buffer } : { text: buffer.toString('utf8') }) };
    }
    const streamed = Boolean(values.stream) || await sizeOf(input) > STREAM_FROM_BYTES;
    return { path: input, label: labelOf(input), streamed, ...(streamed ? { buffer: await readBuffer(input) } : {}) };
}

function outputFor(values, source) {
    return values.output ? outputPath(values.output) : (source.stdin ? '-' : undefined);
}

const TASKS = {
    parse: (source, values, io) => {
        const options = {
            input: source.path, output: outputFor(values, source), format: values.format,
            typed_numbers: Boolean(values['typed-numbers']), overwrite: values.force,
        };
        return source.streamed
            ? parseStreamed({ ...options, edi: source.buffer, stdout: io.stdout })
            : parseFile({ ...options, edi: source.text, write: writer(io) });
    },

    // With lines, each error gets the line its segment starts on, for SARIF, so the file's text isn't kept.
    validate: async (source, values, io, { lines = false } = {}) => {
        const options = { input: source.path, format: values.format, ...validationOptions(values) };
        if (source.streamed)
            return validateStreamed({ ...options, edi: source.buffer, lines });
        const edi = source.text ?? await fs.readFile(source.path, 'utf8').catch(() => undefined);
        const result = await validateFile({ ...options, edi });
        if (lines) {
            const format = getFormat(result.format);
            for (const error of result.errors)
                error.line = format.lineOf ? format.lineOf(edi, error.segment_position) : 1;
        }
        return result;
    },

    ack: (source, values, io) => {
        const options = {
            input: source.path, output: outputFor(values, source), format: values.format, ack_type: values.type,
            include_accepted: !values['rejected-only'], suppress_ta1: Boolean(values['no-ta1']),
            ...validationOptions(values), overwrite: values.force, write: writer(io),
        };
        return source.streamed
            ? acknowledgeStreamed({ ...options, edi: source.buffer })
            : acknowledgeFile({ ...options, edi: source.text });
    },
};

/** Runs one input: { label, result }, or { label, error }. */
export async function runOne(kind, input, values, io, options) {
    try {
        const source = await loadSource(input, values, io.stdin);
        return { label: source.label, result: await TASKS[kind](source, values, io, options) };
    } catch (error) {
        return { label: labelOf(input), error };
    }
}

/**
 * Runs every input and calls each(outcome) in input order. With --jobs above 1, files are worked on in that many
 * worker threads at once, which ediFabric Native 2.0.0 allows; each still gets its outcome in input order.
 */
export async function runAll(kind, inputs, values, io, each, options = {}) {
    const jobs = values.jobs ? toInteger(values.jobs, '--jobs', 1, 64) : 1;
    if (jobs === 1 || inputs.length < 2 || inputs.includes('-')) {
        for (const input of inputs)
            each(await runOne(kind, input, values, io, options));
        return;
    }
    await runInWorkers(kind, inputs, values, io, Math.min(jobs, inputs.length, os.availableParallelism?.() ?? jobs), each, options);
}

function runInWorkers(kind, inputs, values, io, count, each, options) {
    return new Promise((resolve, reject) => {
        const outcomes = new Array(inputs.length);
        const workers = [];
        let next = 0;
        let emitted = 0;
        let failed = false;

        const stop = (error) => {
            if (failed)
                return;
            failed = true;
            Promise.all(workers.map((w) => w.terminate())).finally(() => reject(error));
        };
        const send = (worker) => {
            if (next < inputs.length) {
                const index = next++;
                worker.postMessage({ index, kind, input: inputs[index], values, options });
            }
        };
        const emit = () => {
            while (emitted < inputs.length && outcomes[emitted]) {
                try {
                    each(outcomes[emitted++]);
                } catch (error) {
                    stop(error);
                    return;
                }
            }
            if (emitted === inputs.length)
                Promise.all(workers.map((w) => w.terminate())).then(() => resolve());
        };

        for (let i = 0; i < count; i++) {
            const worker = new Worker(new URL('./worker.js', import.meta.url), { env: { ...io.env } });
            workers.push(worker);
            worker.on('message', ({ index, label, result, error }) => {
                outcomes[index] = error
                    ? { label, error: error.edi ? new EdiError(error.message, error.code) : new Error(error.message) }
                    : { label, result };
                send(worker);
                emit();
            });
            worker.on('error', stop);
            send(worker);
        }
    });
}
