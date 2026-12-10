// The edifabric command with ediFabric Native 2.0.0: streaming large files, typed numbers, building by the models,
// a custom model from --model-path, and --jobs. --stream makes small files take the path large ones take.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { FIXTURES, makeWorkFolder, useEnvironment } from './helpers.js';

const folder = makeWorkFolder();
useEnvironment(folder);
const file = (name) => path.join(folder, name);
const read = (name) => fs.readFileSync(file(name), 'utf8');
const original = fs.readFileSync(path.join(FIXTURES, '837p.txt'), 'utf8');

let main;
before(async () => { ({ main } = await import('../src/cli/main.js')); });
after(() => fs.rmSync(folder, { recursive: true, force: true }));

async function run(args, stdin = '') {
    let stdout = '';
    let stderr = '';
    const io = {
        stdout: { write: (text) => { stdout += text; } },
        stderr: { write: (text) => { stderr += text; } },
        stdin: Readable.from([stdin]),
        env: process.env,
    };
    const cwd = process.cwd();
    process.chdir(folder);
    try {
        const code = await main(args, io);
        return { code, stdout, stderr };
    } finally {
        process.chdir(cwd);
    }
}

// The SE01 of each transaction set, and the segments it actually has.
function seCounts(edi) {
    const counts = [];
    let segments = 0;
    for (const segment of edi.split('~').map((s) => s.trim()).filter(Boolean)) {
        const id = segment.split('*')[0];
        if (id === 'ST')
            segments = 0;
        segments++;
        if (id === 'SE')
            counts.push([Number(segment.split('*')[1]), segments]);
    }
    return counts;
}

describe('streaming', () => {
    test('parse --stream writes the same JSON as parse, and the same summary', async () => {
        const plain = await run(['parse', '837p_two.txt', '-o', 'plain.json', '--json']);
        const streamed = await run(['parse', '837p_two.txt', '-o', 'streamed.json', '--stream', '--json']);
        assert.equal(streamed.code, 0, streamed.stderr);
        assert.equal(read('streamed.json'), read('plain.json'));
        const a = JSON.parse(plain.stdout);
        const b = JSON.parse(streamed.stdout);
        assert.equal(b.streamed, true);
        assert.equal(b.transaction_count, a.transaction_count);
        assert.equal(b.interchanges[0].groups[0].transactions.length, 2);
    });

    test('parse --stream writes to standard output', async () => {
        const { code, stdout } = await run(['parse', '837p.txt', '--stream', '-o', '-']);
        assert.equal(code, 0);
        await run(['parse', '837p.txt', '-o', 'one.json']);
        assert.equal(stdout, `${read('one.json')}
`);
    });

    test('parse --stream refuses to replace a file unless forced, and leaves it as it was', async () => {
        fs.writeFileSync(file('kept.json'), 'kept');
        const refused = await run(['parse', '837p.txt', '-o', 'kept.json', '--stream']);
        assert.equal(refused.code, 5, refused.stderr);
        assert.equal(read('kept.json'), 'kept');
        assert.equal((await run(['parse', '837p.txt', '-o', 'kept.json', '--stream', '-f'])).code, 0);
        assert.notEqual(read('kept.json'), 'kept');
    });

    test('validate --stream finds the same errors, and SARIF points at the same lines', async () => {
        const plain = await run(['validate', '837p_error.txt', '--snip', '4', '--report', 'sarif']);
        const streamed = await run(['validate', '837p_error.txt', '--snip', '4', '--report', 'sarif', '--stream']);
        assert.equal(streamed.code, 1);
        assert.deepEqual(JSON.parse(streamed.stdout).runs[0].results, JSON.parse(plain.stdout).runs[0].results);
        assert.equal((await run(['validate', '837p.txt', '--stream'])).code, 0);
    });

    test('ack --stream writes the same acknowledgment', async () => {
        await run(['ack', '837p_error.txt', '-o', 'plain.999']);
        const streamed = await run(['ack', '837p_error.txt', '-o', 'streamed.999', '--stream']);
        assert.equal(streamed.code, 1, streamed.stderr);
        assert.equal(read('streamed.999'), read('plain.999'));
    });

    test('build --stream writes the same EDI, a segment at a time', async () => {
        await run(['build', 'plain.json', '-o', 'plain.edi']);
        const streamed = await run(['build', 'plain.json', '-o', 'streamed.edi', '--stream', '--json']);
        assert.equal(streamed.code, 0, streamed.stderr);
        assert.equal(read('streamed.edi'), read('plain.edi'));
        assert.equal(JSON.parse(streamed.stdout).streamed, true);

        await run(['build', 'plain.json', '-o', 'plain-one-line.edi', '--single-line']);
        await run(['build', 'plain.json', '-o', 'streamed-one-line.edi', '--single-line', '--stream']);
        assert.equal(read('streamed-one-line.edi'), read('plain-one-line.edi'));
    });

    test('build --stream --update-counts sets the trailer counts as the segments pass', async () => {
        const json = JSON.parse(read('plain.json'));
        const transaction = json[0].Groups[0].Transactions[0];
        transaction.Loop2000A[0].Loop2000B[0].Loop2000C[0].Loop2300[0].Loop2400.pop();
        json[0].Groups[0].Transactions.pop();
        fs.writeFileSync(file('shorter.json'), JSON.stringify(json));

        const { code, stderr } = await run(['build', 'shorter.json', '-o', 'shorter.edi', '--stream', '--update-counts']);
        assert.equal(code, 0, stderr);
        const edi = read('shorter.edi');
        for (const [declared, actual] of seCounts(edi))
            assert.equal(declared, actual);
        assert.match(edi, /GE\*1\*/);
        assert.equal((await run(['validate', 'shorter.edi'])).code, 0);
    });

    test('build --stream builds standard input to standard output', async () => {
        const { code, stdout } = await run(['build', '-', '--stream'], read('plain.json'));
        assert.equal(code, 0);
        assert.equal(stdout, read('plain.edi'));
    });

    test('build --stream takes a JSON file, not a folder of parts', async () => {
        fs.mkdirSync(file('parts'), { recursive: true });
        assert.equal((await run(['build', 'parts', '--stream'])).code, 2);
    });
});

describe('typed numbers and models', () => {
    test('parse --typed-numbers, then build --models, gives the file back', async () => {
        const parsed = await run(['parse', '837p.txt', '-o', 'typed.json', '--typed-numbers']);
        assert.equal(parsed.code, 0, parsed.stderr);
        assert.match(read('typed.json'), /"[A-Za-z0-9_]+":\s*\d+(\.\d+)?[,}]/);
        for (const stream of [[], ['--stream']]) {
            const out = `typed${stream.length}.edi`;
            const built = await run(['build', 'typed.json', '-o', out, '--models', ...stream]);
            assert.equal(built.code, 0, built.stderr);
            assert.equal(read(out).replace(/[\r\n]/g, ''), original.replace(/[\r\n]/g, ''));
        }
    });

    test('build --model names a model that isn\'t there, with exit code 4', async () => {
        const { code, stderr } = await run(['build', 'typed.json', '-o', 'nope.edi', '--model', 'NoSuchModel']);
        assert.equal(code, 4, stderr);
        assert.match(stderr, /NoSuchModel|not found/);
        assert.equal(fs.existsSync(file('nope.edi')), false);
        const streamed = await run(['build', 'typed.json', '-o', 'nope.edi', '--model', 'NoSuchModel', '--stream']);
        assert.equal(streamed.code, 4, streamed.stderr);
        assert.equal(fs.existsSync(file('nope.edi')), false, 'no partial file is left');
    });
});

describe('--jobs', () => {
    const inputs = ['837p.txt', '837p_error.txt', '837p_two.txt'];

    test('validate gives the same report in the same order', async () => {
        const one = await run(['validate', ...inputs, '--report', 'json']);
        const three = await run(['validate', ...inputs, '--report', 'json', '--jobs', '3']);
        assert.equal(three.code, one.code);
        assert.equal(three.stdout, one.stdout);
    });

    test('parse and ack write the same files', async () => {
        fs.mkdirSync(file('jobs'), { recursive: true });
        for (const name of inputs)
            fs.copyFileSync(file(name), file(`jobs/${name}`));
        const parsed = await run(['parse', 'jobs', '-j', '2', '--json']);
        assert.equal(parsed.code, 0, parsed.stderr);
        // In the order the folder is listed in, as without --jobs.
        const order = JSON.parse(parsed.stdout).map((r) => path.basename(r.input));
        assert.deepEqual(order, [...inputs].sort((x, y) => x.localeCompare(y)));
        for (const name of inputs) {
            await run(['parse', name, '-o', `${name}.one.json`]);
            assert.equal(read(`jobs/${name}.json`), read(`${name}.one.json`));
        }
        const acked = await run(['ack', 'jobs/*.txt', '-j', '3', '--json']);
        assert.equal(acked.code, 1, acked.stderr);
        assert.deepEqual(JSON.parse(acked.stdout).map((r) => r.valid), [true, false, true]);
        for (const name of inputs) {
            await run(['ack', name, '-o', `${name}.one.999`]);
            assert.equal(read(`jobs/${name}.999`), read(`${name}.one.999`));
        }
    });

    test('a file that can\'t be read is reported in its place', async () => {
        fs.writeFileSync(file('not-edi.txt'), 'hello');
        const { code, stdout } = await run(['validate', '837p.txt', 'not-edi.txt', '837p_two.txt', '--report', 'json', '-j', '2']);
        assert.equal(code, 1);
        const report = JSON.parse(stdout);
        assert.deepEqual(report.map((r) => r.file), ['837p.txt', 'not-edi.txt', '837p_two.txt']);
        assert.ok(report[1].error);
    });

    test('must be a whole number', async () => {
        assert.equal((await run(['validate', ...inputs, '--jobs', 'many'])).code, 2);
    });
});

// Last, as --model-path adds the model to ediFabric Native for the rest of the process, as it does for a command.
describe('--model-path', () => {
    before(() => {
        const model = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'map', 'model837P.json'), 'utf8').replace(/^﻿/, ''));
        for (const message of Object.values(model.Messages))
            message.Model = 'Partner837P';
        fs.writeFileSync(file('partner.json'), JSON.stringify(model));
    });

    test('parses with the custom model, here and in the worker threads', async () => {
        const one = await run(['parse', '837p.txt', '-o', 'partner.parsed.json', '--model-path', 'partner.json', '--json']);
        assert.equal(one.code, 0, one.stderr);
        assert.equal(JSON.parse(one.stdout).interchanges[0].groups[0].transactions[0].model, 'Partner837P');

        fs.mkdirSync(file('partner'), { recursive: true });
        fs.copyFileSync(file('837p.txt'), file('partner/a.txt'));
        fs.copyFileSync(file('837p_two.txt'), file('partner/b.txt'));
        const many = await run(['parse', 'partner', '--model-path', 'partner.json', '-j', '2', '--json']);
        assert.equal(many.code, 0, many.stderr);
        for (const result of JSON.parse(many.stdout))
            assert.equal(result.interchanges[0].groups[0].transactions[0].model, 'Partner837P');
    });

    test('builds by the custom model with --model', async () => {
        const { code, stderr } = await run(['build', 'typed.json', '-o', 'partner.edi', '--model-path', 'partner.json', '--model', 'Partner837P']);
        assert.equal(code, 0, stderr);
        assert.equal(read('partner.edi').replace(/[\r\n]/g, ''), original.replace(/[\r\n]/g, ''));
    });

    test('a model that isn\'t a model is an error with exit code 4', async () => {
        fs.writeFileSync(file('bad-model.json'), '{"not":"a model"}');
        const { code, stderr } = await run(['validate', '837p.txt', '--model-path', 'bad-model.json']);
        assert.equal(code, 4, stderr);
        assert.match(stderr, /model/);
    });
});
