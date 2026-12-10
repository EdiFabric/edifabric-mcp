// Raw X12 read from a buffer, a segment at a time, for files too large to hold as text or as JSON.
// Positions count ISA as segment 1, as validation errors do.

const BOM = [0xef, 0xbb, 0xbf];
const LINE_FEED = 0x0a;

function isSpace(byte) {
    return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

/** Where the interchange starts and its separators, or null when the buffer is too short to be X12. */
export function delimitersOf(buffer) {
    let start = buffer[0] === BOM[0] && buffer[1] === BOM[1] && buffer[2] === BOM[2] ? 3 : 0;
    while (start < buffer.length && isSpace(buffer[start]))
        start++;
    if (buffer.length < start + 106)
        return null;
    return { start, element: buffer[start + 3], terminator: buffer[start + 105] };
}

/**
 * Calls visit(position, from, to) for each segment: from and to are its bytes, without the terminator and the white
 * space around it, as splitSegments trims them. Stops when visit returns false.
 */
export function forEachSegment(buffer, visit) {
    const delimiters = delimitersOf(buffer);
    if (!delimiters)
        return;
    let index = delimiters.start;
    let position = 0;
    while (index < buffer.length) {
        let end = buffer.indexOf(delimiters.terminator, index);
        if (end < 0)
            end = buffer.length;
        let from = index;
        let to = end;
        while (from < to && isSpace(buffer[from]))
            from++;
        while (to > from && isSpace(buffer[to - 1]))
            to--;
        if (to > from && visit(++position, from, to, delimiters) === false)
            return;
        index = end + 1;
    }
}

// The segment ID: the bytes up to the first element separator, at most three.
function idOf(buffer, from, to, element) {
    let end = from;
    while (end < to && end - from < 4 && buffer[end] !== element)
        end++;
    return buffer.toString('latin1', from, end);
}

/** The text of the segments at the given positions. */
export function segmentsAt(buffer, positions) {
    const wanted = new Set(positions);
    const found = new Map();
    if (!wanted.size)
        return found;
    const last = Math.max(...wanted);
    forEachSegment(buffer, (position, from, to) => {
        if (wanted.has(position))
            found.set(position, buffer.toString('utf8', from, to));
        return position < last;
    });
    return found;
}

/** The line each of the given segments starts on, for reports that point into the file. */
export function linesAt(buffer, positions) {
    const wanted = new Set(positions);
    const found = new Map();
    if (!wanted.size)
        return found;
    const last = Math.max(...wanted);
    let line = 1;
    let counted = 0;
    forEachSegment(buffer, (position, from) => {
        if (wanted.has(position)) {
            for (let at = buffer.indexOf(LINE_FEED, counted); at >= 0 && at < from; at = buffer.indexOf(LINE_FEED, at + 1))
                line++;
            counted = from;
            found.set(position, line);
        }
        return position < last;
    });
    return found;
}

/**
 * What the file contains, from its envelope segments alone: the same as summarize gives from the JSON, without the
 * model of each transaction set, which only parsing finds.
 */
export function summarizeRaw(buffer) {
    const interchanges = [];
    let interchange = null;
    let group = null;
    let count = 0;
    forEachSegment(buffer, (position, from, to, { element }) => {
        const id = idOf(buffer, from, to, element);
        if (id !== 'ISA' && id !== 'GS' && id !== 'ST')
            return true;
        const fields = buffer.toString('utf8', from, to).split(String.fromCharCode(element));
        if (id === 'ISA') {
            interchange = {
                sender: `${(fields[5] || '').trim()}/${(fields[6] || '').trim()}`,
                receiver: `${(fields[7] || '').trim()}/${(fields[8] || '').trim()}`,
                control_number: fields[13],
                date: fields[9],
                usage: fields[15] === 'P' ? 'production' : fields[15] === 'T' ? 'test' : fields[15],
                groups: [],
            };
            interchanges.push(interchange);
            group = null;
        } else if (id === 'GS') {
            group = { functional_id: fields[1], control_number: fields[6], version: fields[8], transactions: [] };
            interchange?.groups.push(group);
        } else {
            count++;
            group?.transactions.push({ type: fields[1], control_number: fields[2], version: fields[3] || group.version });
        }
        return true;
    });
    return { transaction_count: count, interchanges };
}

/** The transaction sets in raw X12, as "837 005010X222A1", reading no further than limit bytes. */
export function transactionsInBuffer(buffer, limit = 1024 * 1024) {
    const found = new Set();
    let groupVersion = '';
    forEachSegment(buffer, (position, from, to, { element }) => {
        const id = idOf(buffer, from, to, element);
        if (id === 'GS' || id === 'ST') {
            const fields = buffer.toString('utf8', from, to).split(String.fromCharCode(element));
            if (id === 'GS')
                groupVersion = fields[8] || '';
            else
                found.add(`${fields[1]} ${fields[3] || groupVersion}`.trim());
        }
        return to < limit;
    });
    return [...found];
}

/**
 * A function that sets the trailer counts of segments as they're written, as updateCounts does for a whole file:
 * SE01 to the segments from ST to SE, GE01 to the transaction sets in the group, and IEA01 to the groups. Each
 * segment is given with its terminator, and returned with it.
 */
export function countingSegments() {
    let element = null;
    let segments = 0;
    let transactions = 0;
    let groups = 0;
    return (segment) => {
        if (element === null && segment.startsWith('ISA'))
            element = segment[3];
        if (element === null)
            return segment;
        const terminator = segment.at(-1);
        const fields = segment.slice(0, -1).split(element);
        switch (fields[0]) {
            case 'ISA':
                groups = 0;
                return segment;
            case 'GS':
                groups++;
                transactions = 0;
                return segment;
            case 'ST':
                transactions++;
                segments = 1;
                return segment;
            case 'SE':
                fields[1] = String(++segments);
                break;
            case 'GE':
                fields[1] = String(transactions);
                break;
            case 'IEA':
                fields[1] = String(groups);
                break;
            default:
                segments++;
                return segment;
        }
        return fields.join(element) + terminator;
    };
}
