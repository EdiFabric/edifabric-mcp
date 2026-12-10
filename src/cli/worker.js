// A worker thread of the edifabric command, for --jobs: it parses, validates or acknowledges the files it's sent,
// one at a time, and posts back each outcome. Its environment is the command's, so it uses the same serial and map.
// A model from --model-path was added to ediFabric Native by the command, and Native shares it with every thread.
import { parentPort } from 'node:worker_threads';
import { EdiError } from '../errors.js';
import { runOne } from './tasks.js';

// Workers write files only: the command runs standard input itself.
const io = {
    stdin: null,
    stdout: { write() { throw new Error('A worker has no standard output.'); } },
};

parentPort.on('message', async ({ index, kind, input, values, options }) => {
    const { label, result, error } = await runOne(kind, input, values, io, options);
    parentPort.postMessage(error
        ? { index, label, error: { message: error.message, code: error.code, edi: error instanceof EdiError } }
        : { index, label, result });
});
