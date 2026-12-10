// The operations behind the MCP tools and the CLI commands. They take full paths: the MCP server checks them
// against the allowed folders first, and the CLI takes them as the user gives them.
import path from 'node:path';
import { EdiError } from './errors.js';
import { getEngine } from './native.js';
import { allFormats, chooseFormat, chooseFormatForJson, getFormat } from './formats/index.js';
import { besideInput, readText, writeText } from './files.js';
import { isFolder, mergeFolder, splitToFolder } from './parts.js';

/**
 * Runs fn with the format's engine to itself. A custom model from model_path is added to Native for this operation
 * only: it's used before the map for the transactions it describes, and removed when the operation ends.
 */
async function withEngine(format, modelPath, fn) {
    const engine = getEngine(format);
    const model = modelPath ? await readText(modelPath) : null;
    return engine.exclusive(async () => {
        if (!model)
            return fn(engine);
        engine.addModel(model);
        try {
            return await fn(engine);
        } finally {
            engine.clearModels();
        }
    });
}

function parseConfig(typed_numbers) {
    return typed_numbers ? { json: { typed_numbers: true } } : null;
}

/** EDI to JSON, saved to output (by default the input path with .json added), with a summary of the contents. */
export async function parseFile({ input, edi, output, format, typed_numbers = false, model_path, overwrite = false, write = writeText }) {
    edi ??= await readText(input);
    const chosen = chooseFormat(format, edi);
    const { json } = await withEngine(chosen, model_path, (engine) => engine.parse(edi, engine.ParseMode.JSON, parseConfig(typed_numbers)));
    const saved = await write(output || besideInput(input, '.json'), json, overwrite);
    return {
        format: chosen.id,
        output_path: saved,
        ...(typed_numbers ? { typed_numbers: true, note: 'Numbers are JSON numbers: build this JSON back with use_models set to true.' } : {}),
        ...chosen.summarize(JSON.parse(json)),
    };
}

/** Validates an EDI file up to a SNIP level, and returns its errors. Writes nothing. */
export async function validateFile({ input, edi, format, snip_level = 2, max_errors = 100, model_path }) {
    edi ??= await readText(input);
    const chosen = chooseFormat(format, edi);
    const { json, report } = await withEngine(chosen, model_path,
        (engine) => engine.parse(edi, engine.ParseMode.JSON_VALIDATE, chosen.validateConfig({ snip_level, max_errors })));
    return { format: chosen.id, ...chosen.describeErrors(report, edi), ...chosen.summarize(JSON.parse(json)) };
}

/** Validates an EDI file and saves its acknowledgment, by default next to it with the acknowledgment type added. */
export async function acknowledgeFile({ input, edi, output, format, ack_type, include_accepted = true, suppress_ta1 = false,
    snip_level = 2, max_errors = 100, model_path, overwrite = false, write = writeText }) {
    edi ??= await readText(input);
    const chosen = chooseFormat(format, edi);
    const ack = chosen.acknowledgment;
    if (!ack)
        throw new EdiError(`Acknowledgments aren't available for ${chosen.name} yet.`, 'not_available');

    const type = ack_type || ack.defaultType;
    if (!ack.types.includes(type))
        throw new EdiError(`${chosen.name} acknowledgments can be ${ack.types.join(' or ')}.`, 'not_available');

    const config = { ...chosen.validateConfig({ snip_level, max_errors }), ...ack.config({ ack_type: type, include_accepted, suppress_ta1 }) };
    const { report } = await withEngine(chosen, model_path, (engine) => engine.parse(edi, engine.ParseMode.JSON_VALIDATE_ACK, config));
    if (!report.ack)
        throw new EdiError('No acknowledgment was generated. Set include_accepted to true to acknowledge a file without errors.', 'no_ack');

    const saved = await write(output || besideInput(input, `.${type}`), report.ack, overwrite);
    return { format: chosen.id, output_path: saved, ack_type: type, ...chosen.describeErrors(report, edi) };
}

/**
 * JSON to EDI. The input is a JSON file, or a folder of parts from split, which are merged back into their
 * interchange first. The segments are written as they are, except that the trailer counts are set to match the
 * result when update_counts is true, the default for a folder. With use_models, a model or a model_path, it's built by
 * the model of each transaction, so names the model doesn't have are errors, and typed numbers are built back.
 */
export async function buildFile({ input, json, output, format, line_breaks = true, update_counts, use_models = false, model,
    model_path, overwrite = false, write = writeText }) {
    const folder = json === undefined && await isFolder(input);
    let merged = null;
    if (folder) {
        const { json: mergedJson, ...details } = await mergeFolder(input);
        json = mergedJson;
        merged = details;
    } else {
        json ??= await readText(input);
    }

    const chosen = chooseFormatForJson(format, json);
    const models = Boolean(use_models || model || model_path);
    let edi = await withEngine(chosen, model_path, (engine) => engine.build(json, line_breaks ? '\n' : null, { models, model }));
    const recount = update_counts ?? folder;
    if (recount && chosen.updateCounts)
        edi = chosen.updateCounts(edi);

    const saved = await write(output || defaultBuildOutput(input, folder, chosen), edi, overwrite);
    return {
        format: chosen.id,
        output_path: saved,
        segment_count: chosen.countSegments(edi),
        ...(recount ? { counts_updated: true } : {}),
        ...(models ? { built_by_models: true } : {}),
        ...(merged || {}),
    };
}

/**
 * Splits an EDI file. With a split config, ediFabric Native splits it by transaction set (segment_id ST) or by a
 * repeating loop into JSON parts, which build merges back. Without one, each transaction set is saved as its own
 * EDI file, keeping the envelopes.
 */
export async function splitFile({ input, edi, output_folder, format, split, model_path, overwrite = false }) {
    edi ??= await readText(input);
    const chosen = chooseFormat(format, edi);
    const folder = output_folder || besideInput(input, '-split');
    return withEngine(chosen, model_path, (engine) => splitWith(engine, { input, edi, chosen, folder, split, overwrite }));
}

async function splitWith(engine, { input, edi, chosen, folder, split, overwrite }) {
    if (split) {
        const manifest = await splitToFolder({ engine, format: chosen, edi, folder, split, overwrite, source: input });
        return {
            format: chosen.id,
            output_folder: folder,
            split: manifest.split,
            part_count: manifest.parts.length,
            parts: manifest.parts.slice(0, 20).map(({ file, label }) => ({ file, ...(label ? { label } : {}) })),
            ...(manifest.parts.length > 20 ? { more_parts: manifest.parts.length - 20 } : {}),
            envelope: path.join(folder, manifest.envelope),
            manifest: path.join(folder, 'split.json'),
            next: 'Edit or delete the parts, then build the folder to get one EDI file back.',
        };
    }

    const interchanges = JSON.parse(engine.parse(edi, engine.ParseMode.JSON).json);
    const base = path.basename(input).replace(/\.[^.]+$/, '');
    const files = [];
    for (const part of chosen.splitTransactions(interchanges)) {
        const name = `${base}-${part.type}-${part.control_number || files.length + 1}.${chosen.fileExtension}`;
        const saved = await writeText(path.join(folder, name), engine.build(JSON.stringify(part.json), '\n'), overwrite);
        files.push({ path: saved, type: part.type, control_number: part.control_number });
    }
    return { format: chosen.id, file_count: files.length, files };
}

/** Describes a transaction from its model: an outline, one segment, or a JSON skeleton saved to output. */
export async function describeSpec({ transaction, version, format, segment, output = 'outline', output_path, max_depth = 6, overwrite = false }) {
    const chosen = getFormat(format || allFormats()[0].id);
    const spec = chosen.spec;
    const query = spec.modelQuery(String(transaction), String(version));
    const engine = getEngine(chosen);
    const { model, source } = await engine.model(query);
    const described = spec.about(model, query, source);
    // The name and page come from the public Spec Library, so not when online models are off.
    const entry = engine.online ? await spec.libraryEntry(described.transaction, described.version) : {};
    const header = { ...described, ...entry };

    if (segment)
        return { ...header, ...spec.segmentDetail(model, query, segment) };
    if (output === 'skeleton') {
        const json = spec.skeleton(model, query);
        const note = 'Fill in the empty values, add the optional segments you need, then run build_edi and validate_edi. '
            + 'Set the trailer counts, such as SE01, to match the result.';
        if (!output_path)
            return { ...header, skeleton: json, note };
        const saved = await writeText(output_path, JSON.stringify(json, null, 2), overwrite);
        return { ...header, output_path: saved, note };
    }
    return { ...header, outline: spec.outline(model, query, max_depth) };
}

/** The license, models and native library of each format. */
export function status() {
    return allFormats().map((format) => {
        try {
            return getEngine(format).status();
        } catch (error) {
            return { format: format.id, problem: error.message };
        }
    });
}

function defaultBuildOutput(input, folder, format) {
    if (folder)
        return `${input.replace(/[\\/]+$/, '')}.${format.fileExtension}`;
    return input.replace(/\.json$/i, '') + `.${format.fileExtension}`;
}
