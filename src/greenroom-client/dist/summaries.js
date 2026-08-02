const MAX_LENGTH = 120;
// Mirrors first_line() in src/agent_collab/summaries.py. Kept in sync by
// hand; the tests assert the same behaviour on both sides.
//
// Two details that are easy to lose in translation:
//  - Python re-rstrips the truncated slice before appending the ellipsis
//    (`line[:MAX-1].rstrip() + "…"`), because the cut can land right after a
//    word boundary and leave a trailing space. Slicing without re-trimming
//    produces a different string (and a different length) for the same
//    input.
//  - Python's str.splitlines() treats \r\n and a lone \r as line breaks too,
//    not just \n.
export function firstLine(text) {
    const line = text
        .split(/\r\n|\r|\n/)
        .map((part) => part.trim())
        .find((part) => part.length > 0) ?? "";
    if (line.length <= MAX_LENGTH)
        return line;
    return `${line.slice(0, MAX_LENGTH - 1).trimEnd()}…`;
}
