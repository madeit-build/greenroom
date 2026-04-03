function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function normalizeHandles(handles) {
    return Array.from(new Set(handles
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean)));
}
export function parseExplicitMentions(text, handles) {
    const normalizedText = text.toLowerCase();
    const targeted = new Set();
    const broadcasts = new Set();
    for (const broadcast of ["all", "here"]) {
        if (new RegExp(`@${broadcast}\\b`, "i").test(normalizedText)) {
            broadcasts.add(`@${broadcast}`);
        }
    }
    for (const handle of normalizeHandles(handles)) {
        if (new RegExp(`@${escapeRegex(handle)}\\b`, "i").test(normalizedText)) {
            targeted.add(handle);
        }
    }
    return {
        targeted: Array.from(targeted),
        broadcasts: Array.from(broadcasts),
    };
}
