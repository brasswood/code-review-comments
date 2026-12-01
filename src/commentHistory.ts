import { execFile } from 'child_process';
import { promisify } from 'util';

const execFilePromise = promisify(execFile);

export async function resolveCommitHash(repositoryRoot: string, revision: string): Promise<string> {
    const { stdout } = await execFilePromise('git', ['rev-parse', '--verify', `${revision}^{commit}`], { cwd: repositoryRoot });
    return stdout.trim();
}

export async function isCommitAncestor(repositoryRoot: string, ancestor: string, descendant: string): Promise<boolean> {
    if (ancestor === descendant) {
        return true;
    }
    try {
        await execFilePromise('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd: repositoryRoot });
        return true;
    } catch (error) {
        if ((error as { code?: number }).code === 1) {
            return false;
        }
        throw error;
    }
}

export function mapLineAcrossDiff(diff: string, lineNumber: number): number | undefined {
    let offset = 0;
    const hunkPattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
    for (const match of diff.matchAll(hunkPattern)) {
        const oldStart = Number(match[1]);
        const oldCount = Number(match[2] ?? 1);
        const newCount = Number(match[4] ?? 1);
        if (oldCount === 0) {
            if (lineNumber > oldStart) {
                offset += newCount;
            }
            continue;
        }
        if (lineNumber < oldStart) {
            return lineNumber + offset;
        }
        if (lineNumber < oldStart + oldCount) {
            return undefined;
        }
        offset += newCount - oldCount;
    }
    return lineNumber + offset;
}
