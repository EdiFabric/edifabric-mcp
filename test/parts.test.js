// Splitting and merging logic that runs without ediFabric Native: the split config, merging a folder of parts,
// the trailer counts and line numbers. The fixture parts were split from fixtures/837p.txt by loop 2400.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURES } from './helpers.js';
import { emptyArrays, mergeFolder, resolvePointer, splitConfig } from '../src/parts.js';
import { lineOf, updateCounts } from '../src/formats/x12/index.js';

const PARTS = path.join(FIXTURES, 'split-837p-lx');
const parsed = JSON.parse(fs.readFileSync(path.join(FIXTURES, '837p.json'), 'utf8'));

function copyParts() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'edifabric-parts-'));
    for (const name of fs.readdirSync(PARTS))
        fs.copyFileSync(path.join(PARTS, name), path.join(folder, name));
    return folder;
}

describe('split config', () => {
    test('takes the Splitter EdiNation copies', () => {
        assert.deepEqual(splitConfig({ segment_id: 'clm', segment_depth: '4', loop_id: '2300' }),
            { segment_id: 'CLM', segment_depth: 4, loop_id: '2300' });
    });

    test('ST needs no depth or loop', () => {
        assert.deepEqual(splitConfig({ segment_id: 'ST' }), { segment_id: 'ST', segment_depth: 0, loop_id: null });
    });

    test('explains a missing segment or depth', () => {
        assert.throws(() => splitConfig({ segment_depth: 4 }), /segment_id/);
        assert.throws(() => splitConfig({ segment_id: 'CLM' }), /segment_depth/);
        assert.throws(() => splitConfig({ segment_id: 'CLM', segment_depth: -1 }), /segment_depth/);
    });
});

describe('merging a folder of parts', () => {
    test('puts every part back where it came from', async () => {
        const folder = copyParts();
        const result = await mergeFolder(folder);
        assert.deepEqual(JSON.parse(result.json), parsed);
        assert.equal(result.parts_merged, 4);
        assert.deepEqual(result.parts_missing, []);
    });

    test('leaves out deleted parts and reports parts split.json doesn\'t list', async () => {
        const folder = copyParts();
        fs.rmSync(path.join(folder, 'part-000002.json'));
        fs.writeFileSync(path.join(folder, 'part-000009.json'), '{}');
        const result = await mergeFolder(folder);
        const lines = resolvePointer(JSON.parse(result.json), '/0/Groups/0/Transactions/0/Loop2000A/0/Loop2000B/0/Loop2000C/0/Loop2300/0/Loop2400');
        assert.deepEqual(lines.map((l) => l.LX_ServiceLineNumber.AssignedNumber_01), ['1', '3', '4']);
        assert.deepEqual(result.parts_missing, ['part-000002.json']);
        assert.deepEqual(result.parts_ignored, ['part-000009.json']);
    });

    test('follows the order of split.json', async () => {
        const folder = copyParts();
        const manifestPath = path.join(folder, 'split.json');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        manifest.parts.reverse();
        fs.writeFileSync(manifestPath, JSON.stringify(manifest));
        const lines = resolvePointer(JSON.parse((await mergeFolder(folder)).json), manifest.parts[0].target);
        assert.deepEqual(lines.map((l) => l.LX_ServiceLineNumber.AssignedNumber_01), ['4', '3', '2', '1']);
    });

    test('without split.json, fills the one empty array in name order', async () => {
        const folder = copyParts();
        fs.rmSync(path.join(folder, 'split.json'));
        assert.deepEqual(JSON.parse((await mergeFolder(folder)).json), parsed);
    });

    test('without split.json, refuses an envelope with more than one empty array', async () => {
        const folder = copyParts();
        fs.rmSync(path.join(folder, 'split.json'));
        const envelope = JSON.parse(fs.readFileSync(path.join(folder, 'envelope.json'), 'utf8'));
        envelope[0].Groups[0].Extra = [];
        fs.writeFileSync(path.join(folder, 'envelope.json'), JSON.stringify(envelope));
        await assert.rejects(mergeFolder(folder), /2 empty arrays/);
    });

    test('explains a folder without an envelope', async () => {
        const folder = copyParts();
        fs.rmSync(path.join(folder, 'envelope.json'));
        await assert.rejects(mergeFolder(folder), /envelope\.json wasn't found/);
    });

    test('names a part that isn\'t valid JSON', async () => {
        const folder = copyParts();
        fs.writeFileSync(path.join(folder, 'part-000003.json'), '{ "LX_ServiceLineNumber": ');
        await assert.rejects(mergeFolder(folder), /part-000003\.json isn't valid JSON/);
    });

    test('empty arrays are found as JSON Pointers in document order', () => {
        assert.deepEqual(emptyArrays({ a: [], b: { 'c/d': [] }, e: [[]] }), ['/a', '/b/c~1d', '/e/0']);
    });
});

describe('X12 trailer counts', () => {
    const wrong = 'ISA*00*          *00*          *ZZ*1234567        *ZZ*11111          *170508*1141*^*00501*000000101*1*P*:~\n'
        + 'GS*HC*X*Y*20170617*1741*101*X*005010X222A1~\nST*837*0021*005010X222A1~\nBHT*0019~\nSE*99*0021~\n'
        + 'ST*837*0022*005010X222A1~\nSE*1*0022~\nGE*7*101~\nIEA*5*000000101~\n';

    test('are set to the segments, transaction sets and groups in the file', () => {
        const fixed = updateCounts(wrong);
        assert.match(fixed, /\nSE\*3\*0021~\n/);
        assert.match(fixed, /\nSE\*2\*0022~\n/);
        assert.match(fixed, /\nGE\*2\*101~\n/);
        assert.match(fixed, /\nIEA\*1\*000000101~\n$/);
        assert.equal(fixed.replace(/\nSE\*\d+/g, '').replace(/\n(GE|IEA)\*\d+/g, ''), wrong.replace(/\nSE\*\d+/g, '').replace(/\n(GE|IEA)\*\d+/g, ''));
    });

    test('work without line breaks', () => {
        assert.match(updateCounts(wrong.replace(/\n/g, '')), /~SE\*3\*0021~/);
    });
});

describe('X12 line numbers', () => {
    test('are the line a segment starts on', () => {
        const edi = fs.readFileSync(path.join(FIXTURES, '837p.txt'), 'utf8');
        assert.equal(lineOf(edi, 1), 1);
        assert.equal(lineOf(edi, 3), 3);
        assert.equal(lineOf(edi.replace(/\r?\n/g, ''), 3), 1);
    });
});
