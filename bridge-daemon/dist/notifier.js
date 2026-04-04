import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
function escapeAppleScriptString(value) {
    return value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");
}
async function notifyWithOsascript(payload) {
    if (process.platform !== "darwin") {
        return false;
    }
    await execFileAsync("osascript", [
        "-e",
        `display notification "${escapeAppleScriptString(payload.body)}" with title "${escapeAppleScriptString(payload.title)}"`,
    ]);
    return true;
}
export async function notify(payload, mode) {
    if (mode === "off") {
        return;
    }
    if (mode === "console") {
        console.log(`[notify] ${payload.title}: ${payload.body}`);
        return;
    }
    if (mode === "osascript") {
        await notifyWithOsascript(payload);
        return;
    }
    try {
        const delivered = await notifyWithOsascript(payload);
        if (!delivered) {
            console.log(`[notify] ${payload.title}: ${payload.body}`);
        }
    }
    catch (error) {
        console.log(`[notify:fallback] ${payload.title}: ${payload.body}`);
        console.error(error);
    }
}
