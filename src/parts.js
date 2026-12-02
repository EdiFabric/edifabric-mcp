// Splitting EDI into JSON parts with ediFabric Native, and merging a folder of parts back into one interchange.
//
// A split folder holds:
//   part-000001.json ...  one transaction set or repeating loop each, in file order
//   envelope.json         the rest of the file: the interchanges with the arrays the parts came from left empty
//   split.json            the manifest: the split config, and for each part its file and the array it goes back into
//
// Parts can be edited or deleted before merging. A new part goes back in when it's listed in split.json.
import fs from 'node:fs/promises';
import path from 'node:path';
import { EdiError } from './errors.js';
import { readText, writeText } from './files.js';

export const MANIFEST = 'split.json';
export const ENVELOPE = 'envelope.json';
const PART_PATTERN = /^part-\d+\.json$/i;

/** The split config as Native takes it: { segment_id, segment_depth, loop_id }. */
export function splitConfig(split) {
    if (!split || typeof split !== 'object')
        throw new EdiError('The split config must be an object: { "segment_id": "CLM", "segment_depth": 4, "loop_id": "2300" }.', 'split_config');

    const segmentId = String(split.segment_id ?? '').trim().toUpperCase();
    if (!segmentId)
        throw new EdiError('Set segment_id in the split config to ST, or to the first segment of a repeating loop.', 'split_config');

    const depth = Number(split.segment_depth ?? (segmentId === 'ST' ? 0 : NaN));
    if (!Number.isInteger(depth) || depth < 0)
        throw new EdiError('Set segment_depth in the split config to the depth of the segment, a whole number. EdiNation shows it as Depth.', 'split_config');

    const loopId = split.loop_id === undefined || split.loop_id === null || String(split.loop_id).trim() === '' ? null : String(split.loop_id).trim();
    return { segment_id: segmentId, segment_depth: depth, loop_id: loopId };
}

/**
 * Splits EDI text into a folder of JSON parts. The parts are written as Native produces them, so memory stays flat.
 * Returns the manifest, with the paths of the files written.
 */
export async function splitToFolder({ engine, format, edi, folder, split, overwrite, source }) {
    const config = splitConfig(split);
    await prepareFolder(folder, overwrite);

    const parts = [];
    let envelope = null;
    for (const { json, isLast } of engine.split(edi, config)) {
        if (isLast) {
            envelope = json;
            break;
        }
        const file = `part-${String(parts.length + 1).padStart(6, '0')}.json`;
        await writeText(path.join(folder, file), json, true);
        parts.push({ file, label: describePart(format, json) });
    }

    if (!parts.length) {
        throw new EdiError(`The split config matched nothing in the file: no ${config.segment_id} at depth ${config.segment_depth}`
            + `${config.loop_id ? ` in loop ${config.loop_id}` : ''}. A loop can be at more than one depth, such as the claims of an 837P, `
            + 'at depth 4 under the subscriber and 5 under a patient. Load the file in EdiNation and copy the Splitter of the first segment of the loop, '
            + 'which shows segment_id, segment_depth and loop_id.', 'split_no_match');
    }
    if (envelope === null)
        throw new EdiError('ediFabric Native didn\'t return the rest of the file after the parts.', 'native');

    // Each part goes back into the array it came from. With one, that's simple; with several, such as the service
    // lines of several claims, a parse of the file tells how many parts each array had.
    const envelopeJson = JSON.parse(envelope);
    const targets = await findTargets({ engine, edi, envelope: envelopeJson, partCount: parts.length });
    let next = 0;
    for (const target of targets) {
        for (let i = 0; i < target.count; i++)
            parts[next++].target = target.pointer;
    }

    await writeText(path.join(folder, ENVELOPE), envelope, true);
    const manifest = {
        format: format.id,
        source: source ? path.basename(source) : null,
        split: config,
        envelope: ENVELOPE,
        parts: parts.map(({ file, target, label }) => ({ file, target, ...(label ? { label } : {}) })),
    };
    await writeText(path.join(folder, MANIFEST), JSON.stringify(manifest, null, 2), true);
    return manifest;
}

/**
 * Merges a folder of parts into the JSON of one or more interchanges, ready for build. Parts listed in split.json go
 * back where they came from, in its order; a listed part whose file is gone is left out. Without split.json, every
 * part-*.json goes, in name order, into the one empty array in envelope.json.
 */
export async function mergeFolder(folder) {
    const manifestPath = path.join(folder, MANIFEST);
    const manifest = await readJsonIfExists(manifestPath);
    const envelopePath = path.join(folder, manifest?.envelope || ENVELOPE);
    const envelope = await readJson(envelopePath, `${path.basename(envelopePath)} wasn't found in ${folder}. It's written by split_edi, with the parts.`);

    const files = (await fs.readdir(folder)).filter((name) => PART_PATTERN.test(name)).sort();
    let entries;
    let ignored = [];
    if (manifest) {
        if (!Array.isArray(manifest.parts))
            throw new EdiError(`${MANIFEST} has no parts list.`, 'split_manifest');
        const listed = new Set(manifest.parts.map((p) => p.file));
        ignored = files.filter((name) => !listed.has(name));
        entries = manifest.parts;
    } else {
        const empty = emptyArrays(envelope);
        if (empty.length !== 1) {
            throw new EdiError(`Without ${MANIFEST}, the parts can only go back into one place, but ${path.basename(envelopePath)} `
                + `has ${empty.length} empty arrays. Use the folder split_edi wrote, with its ${MANIFEST}.`, 'split_manifest');
        }
        entries = files.map((file) => ({ file, target: empty[0] }));
    }

    const used = [];
    const missing = [];
    for (const entry of entries) {
        const file = path.join(folder, entry.file);
        const part = await readJsonIfExists(file);
        if (part === undefined) {
            missing.push(entry.file);
            continue;
        }
        const array = resolvePointer(envelope, entry.target);
        if (!Array.isArray(array))
            throw new EdiError(`${entry.file} goes into ${entry.target}, which isn't an array in ${path.basename(envelopePath)}.`, 'split_manifest');
        array.push(part);
        used.push(entry.file);
    }

    if (!used.length)
        throw new EdiError(`No parts were found in ${folder}.`, 'split_no_parts');
    return { json: JSON.stringify(envelope), parts_merged: used.length, parts_missing: missing, parts_ignored: ignored };
}

/** Whether a path is a folder, so build can take a file or a folder of parts. */
export async function isFolder(fullPath) {
    try {
        return (await fs.stat(fullPath)).isDirectory();
    } catch {
        return false;
    }
}

async function findTargets({ engine, edi, envelope, partCount }) {
    const empty = emptyArrays(envelope);
    if (empty.length === 1)
        return [{ pointer: empty[0], count: partCount }];

    const full = JSON.parse(engine.parse(edi, engine.ParseMode.JSON).json);
    const targets = [];
    collectTargets(full, envelope, '', targets);
    const total = targets.reduce((sum, t) => sum + t.count, 0);
    if (total !== partCount)
        throw new EdiError(`Couldn't tell where ${partCount} parts go back: the file has ${total} of them in ${targets.length} places.`, 'split_targets');
    return targets;
}

// The arrays that are empty in the envelope and not in the parsed file: where the parts came from, in file order.
function collectTargets(full, envelope, pointer, targets) {
    if (Array.isArray(full) && Array.isArray(envelope)) {
        if (envelope.length === 0 && full.length > 0) {
            targets.push({ pointer, count: full.length });
            return;
        }
        for (let i = 0; i < Math.min(full.length, envelope.length); i++)
            collectTargets(full[i], envelope[i], `${pointer}/${i}`, targets);
        return;
    }
    if (full && envelope && typeof full === 'object' && typeof envelope === 'object') {
        for (const key of Object.keys(envelope)) {
            if (key in full)
                collectTargets(full[key], envelope[key], `${pointer}/${escapePointer(key)}`, targets);
        }
    }
}

/** The JSON Pointers of the empty arrays, in document order. */
export function emptyArrays(value, pointer = '', found = []) {
    if (Array.isArray(value)) {
        if (value.length === 0)
            found.push(pointer);
        value.forEach((item, i) => emptyArrays(item, `${pointer}/${i}`, found));
    } else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value))
            emptyArrays(item, `${pointer}/${escapePointer(key)}`, found);
    }
    return found;
}

export function resolvePointer(value, pointer) {
    if (typeof pointer !== 'string')
        return undefined;
    let current = value;
    for (const token of pointer.split('/').slice(1)) {
        const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
        if (current === null || typeof current !== 'object' || !(key in current))
            return undefined;
        current = current[key];
    }
    return current;
}

function escapePointer(key) {
    return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

// A short label for a part, for the manifest: a transaction by its type and control number, a loop by its first value.
function describePart(format, json) {
    let part;
    try {
        part = JSON.parse(json);
    } catch {
        return null;
    }
    const label = format.describePart?.(part);
    if (label)
        return label;

    const [segment, fields] = Object.entries(part || {})[0] || [];
    const first = fields && typeof fields === 'object' ? Object.values(fields).find((v) => typeof v === 'string') : null;
    return segment ? `${segment}${first ? ` ${first}` : ''}` : null;
}

// A new split replaces only what a previous split in the folder wrote, and only with overwrite.
async function prepareFolder(folder, overwrite) {
    const previous = await readJsonIfExists(path.join(folder, MANIFEST)).catch(() => null);
    const existing = await fs.readdir(folder).catch(() => []);
    const ours = existing.filter((name) => name === MANIFEST || name === ENVELOPE || PART_PATTERN.test(name));
    if (!ours.length)
        return;
    if (!overwrite)
        throw new EdiError(`${folder} already has split parts. Set overwrite to true to replace them, or choose another output folder.`, 'exists');

    const listed = new Set([MANIFEST, ENVELOPE, ...(previous?.parts || []).map((p) => p.file)]);
    for (const name of ours.filter((n) => listed.has(n) || PART_PATTERN.test(n)))
        await fs.rm(path.join(folder, name), { force: true });
}

async function readJson(file, notFoundMessage) {
    const value = await readJsonIfExists(file);
    if (value === undefined)
        throw new EdiError(notFoundMessage, 'not_found');
    return value;
}

// undefined when the file doesn't exist; invalid JSON is an error that names the file.
async function readJsonIfExists(file) {
    let text;
    try {
        text = await readText(file);
    } catch (error) {
        if (error instanceof EdiError && error.code === 'not_found')
            return undefined;
        throw error;
    }
    try {
        return JSON.parse(text.replace(/^﻿/, ''));
    } catch (error) {
        throw new EdiError(`${path.basename(file)} isn't valid JSON: ${error.message}`, 'invalid_json');
    }
}
