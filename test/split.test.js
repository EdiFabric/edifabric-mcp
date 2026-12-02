// split_edi with a splitter, build_edi from a folder of parts, and the same through the edifabric command.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { FIXTURES, call, connect, makeWorkFolder, useEnvironment } from './helpers.js';

const folder = makeWorkFolder();
useEnvironment(folder);
const file = (name) => path.join(folder, name);
const two = fs.readFileSync(path.join(FIXTURES, '837p_two.txt'), 'utf8');
const withoutLineBreaks = (text) => text.replace(/[\r\n]/g, '');
const LINES = { segment_id: 'LX', segment_depth: 6, loop_id: '2400' };

let client;
before(async () => { client = await connect(); });
after(async () => {
    await client.close();
    fs.rmSync(folder, { recursive: true, force: true });
});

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

describe('split_edi with a splitter', () => {
    test('saves each service line as a JSON part, with the envelope and split.json', async () => {
        const result = await call(client, 'split_edi', { input_path: '837p_two.txt', output_folder: 'lines', split: LINES });
        assert.equal(result.part_count, 8, JSON.stringify(result));
        assert.deepEqual(result.split, LINES);

        const manifest = JSON.parse(fs.readFileSync(file('lines/split.json'), 'utf8'));
        assert.equal(manifest.parts.length, 8);
        assert.equal(new Set(manifest.parts.map((p) => p.target)).size, 2, 'the lines of the two claims go back to two places');
        const part = JSON.parse(fs.readFileSync(file('lines/part-000001.json'), 'utf8'));
        assert.ok(part.LX_ServiceLineNumber);
        assert.ok(fs.existsSync(file('lines/envelope.json')));
    });

    test('build_edi merges the folder back into the same X12', async () => {
        const result = await call(client, 'build_edi', { input_path: 'lines', output_path: 'lines.edi' });
        assert.equal(result.parts_merged, 8, JSON.stringify(result));
        assert.equal(result.counts_updated, true);
        assert.equal(withoutLineBreaks(fs.readFileSync(file('lines.edi'), 'utf8')), withoutLineBreaks(two));
    });

    test('a deleted part is left out and SE01 is set to match', async () => {
        fs.rmSync(file('lines/part-000002.json'));
        const result = await call(client, 'build_edi', { input_path: 'lines', output_path: 'lines-7.edi' });
        assert.equal(result.parts_merged, 7);
        assert.deepEqual(result.parts_missing, ['part-000002.json']);
        for (const [declared, actual] of seCounts(fs.readFileSync(file('lines-7.edi'), 'utf8')))
            assert.equal(declared, actual);
    });

    test('splits by transaction set, and a deleted one leaves a valid file', async () => {
        const split = await call(client, 'split_edi', { input_path: '837p_two.txt', output_folder: 'sets', split: { segment_id: 'ST', segment_depth: 0 } });
        assert.equal(split.part_count, 2, JSON.stringify(split));
        fs.rmSync(file('sets/part-000002.json'));

        await call(client, 'build_edi', { input_path: 'sets', output_path: 'one-set.edi' });
        const edi = fs.readFileSync(file('one-set.edi'), 'utf8');
        assert.match(edi, /GE\*1\*/);
        const validation = await call(client, 'validate_edi', { input_path: 'one-set.edi' });
        assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    });

    test('refuses to replace a split folder unless asked to', async () => {
        const again = await call(client, 'split_edi', { input_path: '837p_two.txt', output_folder: 'sets', split: { segment_id: 'ST' } });
        assert.match(again.error, /already has split parts/);
        const replaced = await call(client, 'split_edi', { input_path: '837p_two.txt', output_folder: 'sets', split: { segment_id: 'ST' }, overwrite: true });
        assert.equal(replaced.part_count, 2);
        assert.ok(fs.existsSync(file('sets/part-000002.json')));
    });

    test('explains a splitter that matches nothing', async () => {
        const result = await call(client, 'split_edi', { input_path: '837p_two.txt', output_folder: 'nothing', split: { segment_id: 'LX', segment_depth: 2, loop_id: '2400' } });
        assert.match(result.error, /matched nothing/);
    });
});

describe('the edifabric command', () => {
    let main;
    before(async () => { ({ main } = await import('../src/cli/main.js')); });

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

    test('validate exits with 0 for a valid file and 1 for errors', async () => {
        assert.equal((await run(['validate', '837p.txt'])).code, 0);
        const invalid = await run(['validate', '837p_error.txt']);
        assert.equal(invalid.code, 1);
        assert.match(invalid.stdout, /837p_error\.txt: \d+ errors?/);
    });

    test('validate writes SARIF that points at the line of each error', async () => {
        const { code, stdout } = await run(['validate', '837p_error.txt', '837p.txt', '--report', 'sarif']);
        assert.equal(code, 1);
        const log = JSON.parse(stdout);
        assert.equal(log.version, '2.1.0');
        const results = log.runs[0].results;
        assert.ok(results.length > 0);
        assert.ok(results.every((r) => r.locations[0].physicalLocation.artifactLocation.uri === '837p_error.txt'));
        assert.ok(results.some((r) => r.locations[0].physicalLocation.region.startLine > 1));
    });

    test('validate writes JUnit with a failure for the invalid file', async () => {
        const { stdout } = await run(['validate', '837p.txt', '837p_error.txt', '--report', 'junit']);
        assert.match(stdout, /<testsuites name="edifabric validate" tests="2" failures="1">/);
    });

    test('split and build round-trip a file', async () => {
        const split = await run(['split', '837p_two.txt', '--segment', 'LX', '--depth', '6', '--loop', '2400', '-o', 'cli-lines']);
        assert.equal(split.code, 0, split.stderr);
        assert.match(split.stdout, /8 parts/);
        const build = await run(['build', 'cli-lines', '-o', 'cli-lines.edi']);
        assert.equal(build.code, 0, build.stderr);
        assert.equal(withoutLineBreaks(fs.readFileSync(file('cli-lines.edi'), 'utf8')), withoutLineBreaks(two));
    });

    test('split takes the Splitter JSON EdiNation copies', async () => {
        const split = await run(['split', '837p_two.txt', '--split', JSON.stringify(LINES), '-o', 'cli-json', '--json']);
        assert.equal(split.code, 0, split.stderr);
        assert.equal(JSON.parse(split.stdout).part_count, 8);
    });

    test('parse reads standard input and prints the JSON', async () => {
        const { code, stdout } = await run(['parse', '-'], two);
        assert.equal(code, 0);
        assert.equal(JSON.parse(stdout)[0].Groups[0].Transactions.length, 2);
    });

    test('usage mistakes exit with 2', async () => {
        assert.equal((await run(['split'])).code, 2);
        assert.equal((await run(['nonsense'])).code, 2);
        assert.equal((await run(['validate', '837p.txt', '--snip', '9'])).code, 2);
    });

    test('a missing file exits with 5', async () => {
        assert.equal((await run(['validate', 'nope.txt'])).code, 5);
    });
});
