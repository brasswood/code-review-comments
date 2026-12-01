import { execFile } from 'child_process';
import { promisify } from 'util';

const execFilePromise = promisify(execFile);

export type CommentLineTrace =
    | { status: 'unchanged'; lineNumber: number }
    | { status: 'changed'; changedAt: string; parentHash: string; previousLineNumber: number };

export async function resolveCommitHash(repositoryRoot: string, revision: string): Promise<string> {
    const { stdout } = await execFilePromise('git', ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`], { cwd: repositoryRoot });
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

export async function getCommitPath(repositoryRoot: string, fromRevision: string, toRevision: string): Promise<string[] | undefined> {
    const from = await resolveCommitHash(repositoryRoot, fromRevision);
    const to = await resolveCommitHash(repositoryRoot, toRevision);
    if (from === to) {
        return [from];
    }
    if (!await isCommitAncestor(repositoryRoot, from, to)) {
        return undefined;
    }

    const { stdout } = await execFilePromise('git', ['rev-list', '--parents', '--ancestry-path', `${from}..${to}`], { cwd: repositoryRoot });
    const parents = new Map(stdout.trim().split('\n').filter(Boolean).map(line => {
        const [commit, ...commitParents] = line.split(' ');
        return [commit, commitParents];
    }));
    const path = [to];
    let current = to;
    while (current !== from) {
        const parent = parents.get(current)?.find(candidate => candidate === from || parents.has(candidate));
        if (!parent) {
            return undefined;
        }
        path.push(parent);
        current = parent;
    }
    return path.reverse();
}

export async function traceCommentLine(
    repositoryRoot: string,
    fileName: string,
    originHash: string,
    targetHash: string,
    originLineNumber: number
): Promise<CommentLineTrace | undefined> {
    const commits = await getCommitPath(repositoryRoot, originHash, targetHash);
    if (!commits) {
        return undefined;
    }

    let lineNumber = originLineNumber;
    for (let index = 1; index < commits.length; index++) {
        const parentHash = commits[index - 1];
        const commitHash = commits[index];
        const { stdout } = await execFilePromise('git', [
            'diff', '--no-ext-diff', '--unified=0', parentHash, commitHash, '--', fileName
        ], { cwd: repositoryRoot });
        const nextLine = mapLineAcrossDiff(stdout, lineNumber);
        if (nextLine === undefined) {
            return { status: 'changed', changedAt: commitHash, parentHash, previousLineNumber: lineNumber };
        }
        lineNumber = nextLine;
    }
    return { status: 'unchanged', lineNumber };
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

export async function getWorktreeLineNumber(
    repositoryRoot: string,
    fileName: string,
    headLineNumber: number
): Promise<number | undefined> {
    const { stdout } = await execFilePromise('git', [
        'diff', '--no-ext-diff', '--unified=0', 'HEAD', '--', fileName
    ], { cwd: repositoryRoot });
    return mapLineAcrossDiff(stdout, headLineNumber);
}
