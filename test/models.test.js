// What ediFabric Native 2.0.0 adds to the tools: typed numbers, building by the models, custom models from
// model_path, and splits that overlap.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURES, call, connect, makeWorkFolder, useEnvironment } from './helpers.js';

const folder = makeWorkFolder();
useEnvironment(folder);
const file = (name) => path.join(folder, name);
const original = fs.readFileSync(path.join(FIXTURES, '837p.txt'), 'utf8');
const two = fs.readFileSync(path.join(FIXTURES, '837p_two.txt'), 'utf8');
const withoutLineBreaks = (text) => text.replace(/[\r\n]/g, '');
const readJson = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
const LINES = { segment_id: 'LX', segment_depth: 6, loop_id: '2400' };

// The test model, renamed, so the summary shows which model a file was read with.
function partnerModel(name) {
    const model = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'map', 'model837P.json'), 'utf8').replace(/^﻿/, ''));
    for (const message of Object.values(model.Messages))
        message.Model = name;
    fs.writeFileSync(file(`${name}.json`), JSON.stringify(model));
    return `${name}.json`;
}

const claimOf = (interchanges) => interchanges[0].Groups[0].Transactions[0].Loop2000A[0].Loop2000B[0].Loop2000C[0].Loop2300[0];

let client;
before(async () => { client = await connect(); });
after(async () => {
    await client.close();
    fs.rmSync(folder, { recursive: true, force: true });
});

describe('typed numbers', () => {
    test('parse_edi writes amounts as JSON numbers when asked', async () => {
        const result = await call(client, 'parse_edi', { input_path: '837p.txt', output_path: 'typed.json', typed_numbers: true });
        const claim = claimOf(readJson('typed.json'));

        assert.equal(result.typed_numbers, true);
        assert.match(result.note, /use_models/);
        assert.equal(claim.CLM_ClaimInformation.TotalClaimChargeAmount_02, 100);
        assert.equal(claim.Loop2400[0].SV1_ProfessionalService.LineItemChargeAmount_02, 40);
    });

    test('they stay strings by default', async () => {
        await call(client, 'parse_edi', { input_path: '837p.txt', output_path: 'strings.json' });

        assert.equal(claimOf(readJson('strings.json')).CLM_ClaimInformation.TotalClaimChargeAmount_02, '100');
    });

    test('build_edi with use_models builds them back to the same X12', async () => {
        const result = await call(client, 'build_edi', { input_path: 'typed.json', output_path: 'typed.edi', use_models: true, line_breaks: false });

        assert.equal(result.built_by_models, true);
        assert.equal(fs.readFileSync(result.output_path, 'utf8'), withoutLineBreaks(original));
    });
});

describe('build_edi by the models', () => {
    test('reports a name the model doesn\'t have, which it otherwise skips', async () => {
        const json = fs.readFileSync(file('strings.json'), 'utf8').replace('"PatientControlNumber_01"', '"PatientControlNumbr_01"');
        fs.writeFileSync(file('misspelled.json'), json);

        const byModels = await call(client, 'build_edi', { input_path: 'misspelled.json', output_path: 'misspelled.edi', use_models: true });
        const byNames = await call(client, 'build_edi', { input_path: 'misspelled.json', output_path: 'misspelled-names.edi' });

        assert.match(byModels.error, /PatientControlNumbr_01/);
        assert.equal(byNames.built_by_models, undefined);
        assert.ok(fs.existsSync(byNames.output_path));
    });

    test('builds every transaction by the model named in model', async () => {
        const model_path = partnerModel('Named837P');

        const result = await call(client, 'build_edi', { input_path: 'strings.json', output_path: 'named.edi', model: 'Named837P', model_path, line_breaks: false });

        assert.equal(result.built_by_models, true);
        assert.equal(fs.readFileSync(result.output_path, 'utf8'), withoutLineBreaks(original));
    });

    test('says how a model is found when there\'s none by that name', async () => {
        const result = await call(client, 'build_edi', { input_path: 'strings.json', output_path: 'unnamed.edi', model: 'Nowhere837P' });

        // Offline, the map has no such model; online, EdiNation hasn't either.
        assert.match(result.error, /No model was found for transaction 837 005010X222A1 Nowhere837P|Format not found in EdiNation for model=Nowhere837P/);
        assert.match(result.error, /transaction:model/);
    });
});

describe('model_path', () => {
    test('reads the file with the custom model, for that call only', async () => {
        const model_path = partnerModel('Partner837P');

        const custom = await call(client, 'parse_edi', { input_path: '837p.txt', output_path: 'custom.json', model_path });
        const after = await call(client, 'parse_edi', { input_path: '837p.txt', output_path: 'after.json' });

        assert.equal(custom.interchanges[0].groups[0].transactions[0].model, 'Partner837P');
        assert.equal(after.interchanges[0].groups[0].transactions[0].model, 'Local837P');
    });

    test('validate_edi, acknowledge_edi, build_edi and split_edi take it too', async () => {
        const model_path = partnerModel('Partner837P');

        const valid = await call(client, 'validate_edi', { input_path: '837p.txt', model_path });
        const ack = await call(client, 'acknowledge_edi', { input_path: '837p.txt', model_path });
        const built = await call(client, 'build_edi', { input_path: 'custom.json', output_path: 'custom.edi', model_path, line_breaks: false });
        const split = await call(client, 'split_edi', { input_path: '837p.txt', output_folder: 'custom-split', split: LINES, model_path });

        assert.equal(valid.valid, true, JSON.stringify(valid.errors));
        assert.equal(ack.valid, true);
        assert.equal(built.built_by_models, true);
        assert.equal(fs.readFileSync(built.output_path, 'utf8'), withoutLineBreaks(original));
        assert.equal(split.part_count, 4);
    });

    test('explains a file that isn\'t a model', async () => {
        fs.writeFileSync(file('not-a-model.json'), '{"x":1}');

        const result = await call(client, 'parse_edi', { input_path: '837p.txt', output_path: 'not-a-model-out.json', model_path: 'not-a-model.json' });

        assert.match(result.error, /model_path must be a model's JSON/);
        assert.equal(fs.existsSync(file('not-a-model-out.json')), false);
    });

    test('must be in an allowed folder', async () => {
        const outside = path.join(os.tmpdir(), 'edifabric-mcp-outside-model.json');

        const result = await call(client, 'validate_edi', { input_path: '837p.txt', model_path: outside });

        assert.ok(result.error, 'a model outside the allowed folders is refused');
    });
});

describe('split_edi', () => {
    test('splits that run at the same time each get their own parts', async () => {
        fs.writeFileSync(file('first.txt'), two);
        fs.writeFileSync(file('second.txt'), original);

        const [first, second] = await Promise.all([
            call(client, 'split_edi', { input_path: 'first.txt', output_folder: 'first-split', split: LINES }),
            call(client, 'split_edi', { input_path: 'second.txt', output_folder: 'second-split', split: LINES }),
        ]);
        const [firstBuilt, secondBuilt] = await Promise.all([
            call(client, 'build_edi', { input_path: 'first-split', output_path: 'first.edi', line_breaks: false }),
            call(client, 'build_edi', { input_path: 'second-split', output_path: 'second.edi', line_breaks: false }),
        ]);

        assert.equal(second.part_count, 4);
        assert.ok(first.part_count > second.part_count);
        assert.equal(fs.readFileSync(firstBuilt.output_path, 'utf8'), withoutLineBreaks(two));
        assert.equal(fs.readFileSync(secondBuilt.output_path, 'utf8'), withoutLineBreaks(original));
    });

    test('each split is a session of its own, so two can step in turn', async () => {
        const { getEngine } = await import('../src/native.js');
        const { getFormat } = await import('../src/formats/index.js');
        const engine = getEngine(getFormat('x12'));
        const alone = (edi) => [...engine.split(edi, LINES)].map((part) => part.json);

        const first = engine.split(two, LINES);
        const second = engine.split(original, LINES);
        const together = [[], []];
        for (let done = [false, false]; !done[0] || !done[1];) {
            for (const [i, split] of [first, second].entries()) {
                if (done[i])
                    continue;
                const step = split.next();
                if (step.done)
                    done[i] = true;
                else
                    together[i].push(step.value.json);
            }
        }

        assert.deepEqual(together[0], alone(two));
        assert.deepEqual(together[1], alone(original));
    });
});
