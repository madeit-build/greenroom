import { mkdir, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
export async function writeStateSnapshot(path, snapshot) {
    const dir = dirname(path);
    const tempPath = join(dir, `.${basename(path)}.tmp`);
    await mkdir(dir, { recursive: true });
    await writeFile(tempPath, JSON.stringify(snapshot, null, 2), "utf8");
    await rename(tempPath, path);
}
