import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';

export class ChartService {
    async extractTgz(tgzBuffer: Buffer, destPath: string): Promise<void> {
        // Ensure destination exists and is clean
        await fs.rm(destPath, { recursive: true, force: true });
        await fs.mkdir(destPath, { recursive: true });

        // Extract to a temp directory first to handle nested chart dirs
        const tempDir = `${destPath}.__extract_temp`;
        await fs.rm(tempDir, { recursive: true, force: true });
        await fs.mkdir(tempDir, { recursive: true });

        try {
            const resolvedTemp = path.resolve(tempDir);
            await pipeline(
                Readable.from(tgzBuffer),
                tar.extract({
                    cwd: tempDir,
                    filter: entryPath => {
                        // Reject paths that traverse outside the destination
                        const resolved = path.resolve(resolvedTemp, entryPath);
                        return resolved.startsWith(resolvedTemp + path.sep) || resolved === resolvedTemp;
                    },
                    noMtime: true
                })
            );

            // Handle nested directory: if extract produced a single subdirectory, move its contents up
            const entries = await fs.readdir(tempDir);
            if (entries.length === 1) {
                const singleEntry = path.join(tempDir, entries[0]);
                const stat = await fs.stat(singleEntry);
                if (stat.isDirectory()) {
                    // Move contents of the single directory to destPath
                    const innerEntries = await fs.readdir(singleEntry);
                    for (const entry of innerEntries) {
                        await fs.rename(path.join(singleEntry, entry), path.join(destPath, entry));
                    }
                    await fs.rm(tempDir, { recursive: true });
                    return;
                }
            }

            // Otherwise move all extracted contents to destPath
            for (const entry of entries) {
                await fs.rename(path.join(tempDir, entry), path.join(destPath, entry));
            }
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
    }

    async createTgz(dirPath: string): Promise<Buffer> {
        const chunks: Buffer[] = [];
        const stream = tar.create({ gzip: true, cwd: dirPath }, await fs.readdir(dirPath));
        for await (const chunk of stream) {
            chunks.push(Buffer.from(chunk as Uint8Array));
        }
        return Buffer.concat(chunks);
    }

    /** Stamps `version` into Chart.yaml. Returns false when there was no Chart.yaml or version line to update. */
    async updateChartVersion(chartDir: string, version: string): Promise<boolean> {
        const chartYamlPath = path.join(chartDir, 'Chart.yaml');
        try {
            const content = await fs.readFile(chartYamlPath, 'utf-8');
            const versionLine = /^version:\s*.+$/m;
            if (!versionLine.test(content)) return false;
            await fs.writeFile(chartYamlPath, content.replace(versionLine, `version: ${version}`), 'utf-8');
            return true;
        } catch (err: unknown) {
            if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') return false;
            throw err;
        }
    }
}
