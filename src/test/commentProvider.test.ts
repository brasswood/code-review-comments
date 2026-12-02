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

    test('lists the resolution commit and labels the origin entry', async () => {
        const comment: Comment = {
            id: 'comment-3', content: 'Resolved later', fileName: 'file.ts', repositoryRoot: '.', lineNumber: 4,
            hash: 'origin', parentHash: 'origin-parent', createdAt: '2026-01-01', completed: true,
            resolvedAt: 'resolution-commit'
        };
        const provider = new CommentProvider(
            [comment],
            async (_root, hash) => hash,
            async (_comment, hash) => hash === 'resolution-commit'
                ? { status: 'unchanged', lineNumber: 9 }
                : undefined,
            async () => 'resolution-parent',
            async () => false
        );

        const groups = await provider.getChildren() as CommitGroup[];
        const origin = groups.find(group => group.hash === 'origin')?.comments[0];
        const resolution = groups.find(group => group.hash === 'resolution-commit')?.comments[0];

        assert.ok(String(provider.getTreeItem(origin!).description).includes('Resolved in resolu'));
        assert.strictEqual(resolution?.diffHash, 'resolution-commit');
        assert.strictEqual(resolution?.diffParentHash, 'resolution-parent');
        assert.strictEqual(resolution?.lineNumber, 9);
        assert.strictEqual((provider.getTreeItem(resolution!).iconPath as vscode.ThemeIcon).id, 'check');
    });

    test('keeps a caution at a change before a later resolution', async () => {
        const comment: Comment = {
            id: 'comment-4', content: 'Changed before resolving', fileName: 'file.ts', repositoryRoot: '.', lineNumber: 4,
            hash: 'origin', parentHash: 'origin-parent', createdAt: '2026-01-01', completed: true,
            resolvedAt: 'resolution-commit'
        };
        const provider = new CommentProvider(
            [comment],
            async (_root, hash) => hash,
            async (_comment, hash) => hash === 'HEAD'
                ? { status: 'changed', changedAt: 'change-commit', parentHash: 'change-parent', previousLineNumber: 5 }
                : undefined,
            async () => 'resolution-parent',
            async (_comment, ancestor, descendant) => ancestor === 'change-commit' && descendant === 'resolution-commit'
        );

        const groups = await provider.getChildren() as CommitGroup[];
        const caution = groups.find(group => group.hash === 'change-commit')?.comments[0];

        assert.strictEqual(caution?.caution, true);
        assert.strictEqual(caution?.lineNumber, 5);
    });

    test('shows the resolution check instead of a caution when both happen in one commit', async () => {
        const comment: Comment = {
            id: 'comment-5', content: 'Resolved with the change', fileName: 'file.ts', repositoryRoot: '.', lineNumber: 4,
            hash: 'origin', parentHash: 'origin-parent', createdAt: '2026-01-01', completed: true,
            resolvedAt: 'change-commit'
        };
        const provider = new CommentProvider(
            [comment],
            async (_root, hash) => hash,
            async (_comment, hash) => hash === 'HEAD' || hash === 'change-commit'
                ? { status: 'changed', changedAt: 'change-commit', parentHash: 'change-parent', previousLineNumber: 6 }
                : undefined,
            async () => 'change-parent',
            async () => false
        );

        const groups = await provider.getChildren() as CommitGroup[];
        const changed = groups.find(group => group.hash === 'change-commit')?.comments[0];

        assert.strictEqual(groups.find(group => group.hash === 'change-commit')?.comments.length, 1);
        assert.strictEqual(changed?.caution, false);
        assert.strictEqual(changed?.lineNumber, 6);
        assert.strictEqual((provider.getTreeItem(changed!).iconPath as vscode.ThemeIcon).id, 'check');
    });

});
