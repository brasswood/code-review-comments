import * as assert from 'assert';
import * as vscode from 'vscode';
import { Comment, CommitGroup } from '../Comment';
import { CommentProvider } from '../CommentProvider';

suite('Comment sidebar history', () => {
    test('keeps the original diff and adds a caution at the first changed commit', async () => {
        const comment: Comment = {
            id: 'comment-1', content: 'Review this line', fileName: 'file.ts', repositoryRoot: '.',
            lineNumber: 4, hash: 'origin', parentHash: 'origin-parent', createdAt: '2026-01-01', completed: false
        };
        const provider = new CommentProvider(
            [comment],
            async (_root, hash) => hash,
            async () => ({ status: 'changed', changedAt: 'changed', parentHash: 'changed-parent', previousLineNumber: 6 }),
            async () => undefined,
            async () => false
        );

        const groups = await provider.getChildren() as CommitGroup[];
        const original = groups.find(group => group.hash === 'origin')?.comments[0];
        const caution = groups.find(group => group.hash === 'changed')?.comments[0];

        assert.strictEqual(original?.diffHash, 'origin');
        assert.strictEqual(original?.diffParentHash, 'origin-parent');
        assert.strictEqual(caution?.caution, true);
        assert.strictEqual(caution?.lineNumber, 6);
        assert.strictEqual(caution?.diffParentHash, 'changed-parent');
        const cautionItem = provider.getTreeItem(caution!);
        assert.strictEqual((cautionItem.iconPath as vscode.ThemeIcon).id, 'warning');
        assert.strictEqual(cautionItem.command?.command, 'code-review-comments.showDiff');
    });

    test('does not add a caution for a resolved comment', async () => {
        const comment: Comment = {
            id: 'comment-2', content: 'Done', fileName: 'file.ts', repositoryRoot: '.', lineNumber: 1,
            hash: 'origin', parentHash: 'origin-parent', createdAt: '2026-01-01', completed: true
        };
        const provider = new CommentProvider(
            [comment], async () => undefined, async () => undefined, async () => undefined, async () => false
        );
        const groups = await provider.getChildren() as CommitGroup[];

        assert.deepStrictEqual(groups.map(group => group.hash), ['origin']);
    });
});
