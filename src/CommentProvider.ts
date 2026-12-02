import * as vscode from 'vscode';
import { Comment, CommentTreeEntry, CommitGroup } from './Comment';
import { CommentLineTrace } from './commentHistory';

type CommentTreeItem = CommentTreeEntry | CommitGroup;

export class CommentProvider implements vscode.TreeDataProvider<CommentTreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<CommentTreeItem | undefined | null | void>();
    private readonly commitSubjects = new Map<string, Promise<string | undefined>>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    constructor(
        private comments: Comment[],
        private readonly getCommitSubject: (repositoryRoot: string, hash: string) => Promise<string | undefined>,
        private readonly getLineHistory: (comment: Comment, targetHash: string) => Promise<CommentLineTrace | undefined>,
        private readonly getCommitParentHash: (repositoryRoot: string, hash: string) => Promise<string | undefined>,
        private readonly isCommitAncestor: (comment: Comment, ancestor: string, descendant: string) => Promise<boolean>
    ) { }

    refresh(comments: Comment[]): void {
        this.comments = comments;
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: CommentTreeItem): vscode.TreeItem {
        if (this.isCommitGroup(element)) {
            const shortHash = element.hash.substring(0, 7);
            const label = `${shortHash} ${element.message ?? '(subject unavailable)'}`;
            const treeItem = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed);
            treeItem.description = `${element.comments.length} comment${element.comments.length === 1 ? '' : 's'}`;
            treeItem.contextValue = 'commitGroup';
            treeItem.iconPath = new vscode.ThemeIcon('git-commit');
            return treeItem;
        }

        const treeItem = new vscode.TreeItem(element.content, vscode.TreeItemCollapsibleState.None);
        const shortParent = element.diffParentHash && element.diffParentHash.length >= 7 ? element.diffParentHash.substring(0, 7) : (element.diffParentHash || 'n/a');
        const shortHash = element.diffHash && element.diffHash.length >= 7 ? element.diffHash.substring(0, 7) : (element.diffHash || 'n/a');
        const resolvedIn = element.resolvedAt && element.diffHash === element.hash
            ? ` - Resolved in ${element.resolvedAt.substring(0, 7)}`
            : '';
        treeItem.description = `${element.fileName}:${element.lineNumber} (${shortParent}<->${shortHash}) - ${new Date(element.createdAt).toLocaleString()}${resolvedIn}`;
        treeItem.command = {
            command: 'code-review-comments.showDiff',
            title: 'Show Diff',
            arguments: [element]
        };
        treeItem.contextValue = 'comment';
        treeItem.iconPath = new vscode.ThemeIcon(element.caution ? 'warning' : (element.completed ? 'check' : 'comment'));
        return treeItem;
    }

    getChildren(element?: CommentTreeItem): Thenable<CommentTreeItem[]> {
        if (!element) {
            return this.commitGroups();
        }
        if (this.isCommitGroup(element)) {
            return Promise.resolve(element.comments);
        }
        return Promise.resolve([]);
    }

    private async commitGroups(): Promise<CommitGroup[]> {
        const groups = new Map<string, CommitGroup>();
        const addEntry = (repositoryRoot: string, hash: string, entry: CommentTreeEntry) => {
            const key = `${repositoryRoot}\0${hash}`;
            let group = groups.get(key);
            if (!group) {
                group = { hash, repositoryRoot, comments: [] };
                groups.set(key, group);
            }
            group.comments.push(entry);
        };
        for (const comment of this.comments) {
            addEntry(comment.repositoryRoot, comment.hash, {
                ...comment,
                diffHash: comment.hash,
                diffParentHash: comment.parentHash,
                caution: false
            });
        }
        await Promise.all(this.comments.map(async comment => {
            const history = await this.getLineHistory(comment, 'HEAD');
            if (history?.status === 'changed') {
                const resolvedAfterChange = comment.completed && !!comment.resolvedAt &&
                    comment.resolvedAt !== history.changedAt &&
                    await this.isCommitAncestor(comment, history.changedAt, comment.resolvedAt);
                if (!comment.completed || resolvedAfterChange) {
                    addEntry(comment.repositoryRoot, history.changedAt, {
                        ...comment,
                        lineNumber: history.previousLineNumber,
                        diffHash: history.changedAt,
                        diffParentHash: history.parentHash,
                        caution: true
                    });
                }
            }

            if (comment.completed && comment.resolvedAt && comment.resolvedAt !== comment.hash) {
                const [parentHash, resolutionHistory] = await Promise.all([
                    this.getCommitParentHash(comment.repositoryRoot, comment.resolvedAt),
                    this.getLineHistory(comment, comment.resolvedAt)
                ]);
                addEntry(comment.repositoryRoot, comment.resolvedAt, {
                    ...comment,
                    lineNumber: resolutionHistory?.status === 'unchanged'
                        ? resolutionHistory.lineNumber
                        : resolutionHistory?.previousLineNumber ?? comment.lineNumber,
                    diffHash: comment.resolvedAt,
                    diffParentHash: parentHash ?? '',
                    caution: false
                });
            }
        }));
        return Promise.all([...groups.values()].map(async group => ({
            ...group,
            message: await this.commitSubject(group)
        })));
    }

    private commitSubject(group: CommitGroup): Promise<string | undefined> {
        const key = `${group.repositoryRoot}\0${group.hash}`;
        const subject = this.commitSubjects.get(key);
        if (subject) {
            return subject;
        }
        const resolvedSubject = this.getCommitSubject(group.repositoryRoot, group.hash);
        this.commitSubjects.set(key, resolvedSubject);
        return resolvedSubject;
    }

    private isCommitGroup(element: CommentTreeItem): element is CommitGroup {
        return 'comments' in element;
    }
}
