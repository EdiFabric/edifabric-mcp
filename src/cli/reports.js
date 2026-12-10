// Validation reports for the CLI: text for people, JUnit for test dashboards, SARIF for code scanning and editors.
import path from 'node:path';
import { createRequire } from 'node:module';

const { version } = createRequire(import.meta.url)('../../package.json');

function plural(count, noun) {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** One file's result as text: valid, or each error with its segment. */
export function textErrors(result) {
    if (result.error)
        return `${result.file}: ${result.error}\n`;
    if (result.valid)
        return `${result.file}: valid (${plural(result.transaction_count, 'transaction set')}, ${plural(result.segment_count, 'segment')})\n`;

    const lines = [`${result.file}: ${plural(result.error_count, 'error')}`];
    for (const error of result.errors) {
        const where = [`segment ${error.segment_position}`, error.element_position && `element ${error.element_position}`,
            error.component_position && `component ${error.component_position}`].filter(Boolean).join(', ');
        lines.push(`  ${where}: ${error.message}${error.segment ? `\n    ${error.segment}` : ''}`);
    }
    if (result.more_errors)
        lines.push(`  ... and ${result.more_errors} more`);
    return `${lines.join('\n')}\n`;
}

/** A JUnit report: one test case per file, failed with its errors. */
export function junitReport(results) {
    const failures = results.filter((r) => !r.valid).length;
    const cases = results.map((r) => {
        const name = escapeXml(r.file);
        if (r.valid)
            return `    <testcase classname="edifabric.validate" name="${name}"/>`;
        const message = r.error || `${r.error_count} ${r.error_count === 1 ? 'error' : 'errors'}`;
        return `    <testcase classname="edifabric.validate" name="${name}">\n`
            + `      <failure message="${escapeXml(message)}">${escapeXml(textErrors(r))}</failure>\n    </testcase>`;
    });
    return '<?xml version="1.0" encoding="UTF-8"?>\n'
        + `<testsuites name="edifabric validate" tests="${results.length}" failures="${failures}">\n`
        + `  <testsuite name="edifabric validate" tests="${results.length}" failures="${failures}">\n`
        + `${cases.join('\n')}\n  </testsuite>\n</testsuites>\n`;
}

/** A SARIF 2.1.0 log: each error as a result at the line its segment starts on. */
export function sarifReport(results, formatOf) {
    const rules = new Map();
    const sarifResults = [];
    for (const r of results) {
        const uri = r.file === '-' ? 'stdin' : r.file.split(path.sep).join('/');
        if (r.error) {
            sarifResults.push({ ruleId: 'edi/unreadable', level: 'error', message: { text: r.error }, locations: [location(uri, 1)] });
            rules.set('edi/unreadable', 'The file couldn\'t be read as EDI');
            continue;
        }
        const format = formatOf(r);
        for (const error of r.errors || []) {
            const ruleId = `edi/${error.code ?? 'error'}`;
            rules.set(ruleId, error.message);
            // validate sets each error's line, so the file's text isn't kept for the report.
            const line = error.line ?? (r.edi && format?.lineOf ? format.lineOf(r.edi, error.segment_position) : 1);
            sarifResults.push({ ruleId, level: 'error', message: { text: `${error.message}${error.segment ? ` (${error.segment})` : ''}` }, locations: [location(uri, line)] });
        }
    }
    const log = {
        $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
        version: '2.1.0',
        runs: [{
            tool: {
                driver: {
                    name: 'edifabric',
                    version,
                    informationUri: 'https://www.edifabric.com/docs/edifabric-native/introduction.html',
                    rules: [...rules].map(([id, text]) => ({ id, shortDescription: { text } })),
                },
            },
            results: sarifResults,
        }],
    };
    return `${JSON.stringify(log, null, 2)}\n`;
}

function location(uri, line) {
    return { physicalLocation: { artifactLocation: { uri }, region: { startLine: line } } };
}

function escapeXml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
