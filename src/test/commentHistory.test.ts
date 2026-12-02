import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { getWorktreeLineNumber, isCommitAncestor, mapLineAcrossDiff, traceCommentLine } from '../commentHistory';

suite('Comment line tracking', () => {
    test('moves a comment when lines are inserted before it', () => {
        assert.strictEqual(mapLineAcrossDiff('@@ -2,0 +3,2 @@\n', 4), 6);
    });

    test('moves a comment when lines are removed before it', () => {
        assert.strictEqual(mapLineAcrossDiff('@@ -2,2 +2,0 @@\n', 5), 3);
    });

    test('marks a comment line changed by a diff hunk', () => {
        assert.strictEqual(mapLineAcrossDiff('@@ -3 +3 @@\n', 3), undefined);
    });

    test('follows a line across commits and stops at its first change', async function () {
        this.timeout(60000);
        const repositoryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-history-'));
        const git = (args: string[]) => execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' }).trim();
        try {
            git(['init']);
            git(['config', 'user.name', 'Test']);
            git(['config', 'user.email', 'test@example.com']);
            const commitFile = (contents: string) => {
                fs.writeFileSync(path.join(repositoryRoot, 'file.ts'), contents);
                git(['add', 'file.ts']);
                git(['commit', '-m', 'update file']);
                return git(['rev-parse', 'HEAD']);
            };
            const origin = commitFile('first\ncommented\nlast\n');
            const shifted = commitFile('added\nfirst\ncommented\nlast\n');
            const changed = commitFile('added\nfirst\nchanged\nlast\n');
            const later = commitFile('added\nfirst\ncommented\nlast\n');

            assert.strictEqual(await isCommitAncestor(repositoryRoot, origin, later), true);
            assert.strictEqual(await isCommitAncestor(repositoryRoot, later, origin), false);
            assert.deepStrictEqual(await traceCommentLine(repositoryRoot, 'file.ts', origin, shifted, 2), {
                status: 'unchanged', lineNumber: 3
            });
            assert.deepStrictEqual(await traceCommentLine(repositoryRoot, 'file.ts', origin, later, 2), {
                status: 'changed', changedAt: changed, parentHash: shifted, previousLineNumber: 3
            });

            fs.writeFileSync(path.join(repositoryRoot, 'file.ts'), 'new\nadded\nfirst\ncommented\nlast\n');
            assert.strictEqual(await getWorktreeLineNumber(repositoryRoot, 'file.ts', 3), 4);
            fs.writeFileSync(path.join(repositoryRoot, 'file.ts'), 'new\nadded\nfirst\nchanged\nlast\n');
            assert.strictEqual(await getWorktreeLineNumber(repositoryRoot, 'file.ts', 3), undefined);
        } finally {
            if (process.platform === 'win32') {
                execFileSync('cmd.exe', ['/d', '/c', 'rmdir', '/s', '/q', repositoryRoot]);
            } else {
                fs.rmSync(repositoryRoot, { recursive: true, force: true });
            }
        }
    });
});
