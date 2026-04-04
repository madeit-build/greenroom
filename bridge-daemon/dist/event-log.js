import { mkdir, appendFile } from "node:fs/promises";
import { dirname } from "node:path";
export async function appendEventLog(logPath, record) {
    await mkdir(dirname(logPath), { recursive: true });
    await appendFile(logPath, `${JSON.stringify(record)}\n`, "utf8");
}
