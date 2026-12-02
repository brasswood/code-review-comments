import * as path from 'path';
import * as vscode from 'vscode';
import { Comment } from './Comment';
import { CommentManager } from './CommentManager';
import { getGitGraphDocument } from './gitGraphUri';

const commentAuthor: vscode.CommentAuthorInformation = {
    name: 'Code Review Comments'
};

function documentFileName(document: vscode.TextDocument): string | undefined {
    if (document.uri.scheme === 'file') {
        return document.uri.fsPath;
    }

    if (document.uri.scheme === 'git-graph') {
        const info = getGitGraphDocument(document.uri);
        return info ? path.resolve(info.repo, info.filePath) : undefined;
    }

    if (document.uri.scheme !== 'git') {
        return undefined;
    }

    try {
        const query = JSON.parse(document.uri.query) as { path?: unknown };
        return typeof query.path === 'string' ? query.path : undefined;
    } catch {
        return undefined;
    }
}

interface DiffContext {
    original: vscode.Uri;
    modified: vscode.Uri;
    side: 'original' | 'modified';
}

interface CommentDecoration {
    comment: Comment;
    lineNumber: number;
    caution: boolean;
    resolved: boolean;
    resolvedAt?: string;
    cautionHash?: string;
    cautionLabel?: string;
}

function revisionFromUri(uri: vscode.Uri): string | undefined {
    if (uri.scheme === 'git-graph') {
        return getGitGraphDocument(uri)?.commit;
    }
    if (uri.scheme !== 'git') {
        return undefined;
    }

    try {
        const query = JSON.parse(uri.query) as { ref?: unknown };
        return typeof query.ref === 'string' && query.ref !== ':' ? query.ref : undefined;
    } catch {
        return undefined;
    }
}

function diffContextForDocument(document: vscode.TextDocument): DiffContext | undefined {
    const documentUri = document.uri.toString();
    for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
            if (!(tab.input instanceof vscode.TabInputTextDiff)) {
                continue;
            }
            const { original, modified } = tab.input;
            if (original.toString() === documentUri) {
                return { original, modified, side: 'original' };
            }
            if (modified.toString() === documentUri) {
                return { original, modified, side: 'modified' };
            }
        }
    }
    return undefined;
}

function commentFileName(comment: Comment): string | undefined {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
        return undefined;
    }

    return path.resolve(
        workspaceFolder.uri.fsPath,
        comment.repositoryRoot,
        comment.fileName
    );
}

async function commentAtWorktreeLine(
    comment: Comment,
    commentManager: CommentManager,
    headLineNumber: number,
    resolvedAt?: string
): Promise<CommentDecoration | undefined> {
    const lineNumber = await commentManager.getWorktreeLineNumber(comment, headLineNumber);
    return lineNumber === undefined
        ? undefined
        : { comment, lineNumber, caution: false, resolved: resolvedAt !== undefined, resolvedAt };
}

async function isBeforeOrAtResolution(comment: Comment, targetHash: string, commentManager: CommentManager): Promise<boolean> {
    return !!comment.resolvedAt && comment.completed &&
        await commentManager.isCommitAncestor(comment, targetHash, comment.resolvedAt);
}

async function commentsAtHead(comments: Comment[], commentManager: CommentManager): Promise<CommentDecoration[]> {
    const results = await Promise.all(comments.map(async (comment): Promise<CommentDecoration | undefined> => {
        const history = await commentManager.getLineHistory(comment, 'HEAD');
        if (history?.status !== 'unchanged') {
            return undefined;
        }
        if (comment.completed && !await isBeforeOrAtResolution(comment, 'HEAD', commentManager)) {
            return undefined;
        }
        if (!comment.completed && comment.resolvedAt) {
            return undefined;
        }
        return commentAtWorktreeLine(comment, commentManager, history.lineNumber, comment.completed ? comment.resolvedAt : undefined);
    }));
    return results.filter((result): result is CommentDecoration => result !== undefined);
}

async function commentsForDocument(
    document: vscode.TextDocument,
    commentManager: CommentManager
): Promise<CommentDecoration[]> {
    const fileName = documentFileName(document);
    const diff = diffContextForDocument(document);
    if (!fileName) {
        return [];
    }
    const comments = commentManager.getComments().filter(comment => commentFileName(comment) === path.resolve(fileName));

    if (!diff) {
        return document.uri.scheme === 'file' ? commentsAtHead(comments, commentManager) : [];
    }

    const worktreeDiff = diff.modified.scheme === 'file';
    const rightHash = worktreeDiff ? 'HEAD' : revisionFromUri(diff.modified);
    if (!rightHash) {
        return [];
    }
    const results = await Promise.all(comments.map(async (comment): Promise<CommentDecoration | undefined> => {
        try {
            const history = await commentManager.getLineHistory(comment, rightHash);
            const visibleAtRight = !comment.completed || await isBeforeOrAtResolution(comment, rightHash, commentManager);
            if (!visibleAtRight || (!comment.completed && comment.resolvedAt)) {
                return undefined;
            }
            const resolvedAt = comment.completed ? comment.resolvedAt : undefined;
            if (history?.status === 'unchanged') {
                if (diff.side === 'modified') {
                    if (!worktreeDiff) {
                        return { comment, lineNumber: history.lineNumber, caution: false, resolved: resolvedAt !== undefined, resolvedAt };
                    }
                    return commentAtWorktreeLine(comment, commentManager, history.lineNumber, resolvedAt);
                }

                if (worktreeDiff) {
                    const worktreeComment = await commentAtWorktreeLine(comment, commentManager, history.lineNumber, resolvedAt);
                    const leftHash = revisionFromUri(diff.original);
                    const leftHistory = leftHash ? await commentManager.getLineHistory(comment, leftHash) : undefined;
                    if (!worktreeComment && leftHistory?.status === 'unchanged') {
                        return {
                            comment,
                            lineNumber: leftHistory.lineNumber,
                            caution: true,
                            resolved: false,
                            cautionLabel: 'the worktree'
                        };
                    }
                }
            }
            if (history?.status === 'changed' && !worktreeDiff && history.changedAt === rightHash && diff.side === 'original') {
                const leftHash = revisionFromUri(diff.original);
                const leftHistory = leftHash ? await commentManager.getLineHistory(comment, leftHash) : undefined;
                if (leftHistory?.status === 'unchanged') {
                    const resolutionIsChange = resolvedAt !== undefined &&
                        await commentManager.resolveCommit(comment, resolvedAt) === history.changedAt;
                    const resolvedAfterChange = resolvedAt !== undefined && !resolutionIsChange &&
                        await commentManager.isCommitAncestor(comment, history.changedAt, resolvedAt);
                    if (resolutionIsChange) {
                        return { comment, lineNumber: leftHistory.lineNumber, caution: false, resolved: true, resolvedAt };
                    }
                    if (!comment.completed || resolvedAfterChange) {
                        return { comment, lineNumber: leftHistory.lineNumber, caution: true, resolved: false, cautionHash: history.changedAt };
                    }
                }
            }
        } catch (error) {
            console.error(`Unable to trace comment ${comment.id} through Git history:`, error);
        }
        return undefined;
    }));
    return results.filter((result): result is CommentDecoration => result !== undefined);
}

/**
 * Adds persisted review comments as native VS Code comment threads.
 *
 * Commit diff annotations follow unchanged lines and warn on changed lines.
 */
export function setupDecorations(
    context: vscode.ExtensionContext,
    commentManager: CommentManager
) {
    const controller = vscode.comments.createCommentController(
        'code-review-comments',
        'Code Review Comments'
    );
    const commentMarker = vscode.window.createTextEditorDecorationType({
        gutterIconPath: context.asAbsolutePath('resources/comment-marker.svg'),
        gutterIconSize: 'cover',
        overviewRulerColor: new vscode.ThemeColor('editorInfo.foreground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right
    });
    const resolvedMarker = vscode.window.createTextEditorDecorationType({
        gutterIconPath: context.asAbsolutePath('resources/resolved-marker.svg'),
        gutterIconSize: 'cover',
        overviewRulerColor: new vscode.ThemeColor('testing.iconPassed'),
        overviewRulerLane: vscode.OverviewRulerLane.Right
    });
    const warningMarker = vscode.window.createTextEditorDecorationType({
        gutterIconPath: context.asAbsolutePath('resources/warning-marker.svg'),
        gutterIconSize: 'cover',
        overviewRulerColor: new vscode.ThemeColor('editorWarning.foreground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right
    });
    const threadsByDocument = new Map<string, vscode.CommentThread[]>();
    const commentByThread = new Map<vscode.CommentThread, Comment>();
    const commentStateByDocument = new Map<string, string>();
    const updateVersionByDocument = new Map<string, number>();

    context.subscriptions.push(controller);
    context.subscriptions.push(commentMarker);
    context.subscriptions.push(resolvedMarker);
    context.subscriptions.push(warningMarker);

    const pruneHiddenDocuments = () => {
        const visibleDocuments = new Set(vscode.window.visibleTextEditors.map(editor => editor.document.uri.toString()));
        for (const [key, threads] of threadsByDocument) {
            if (!visibleDocuments.has(key)) {
                threads.forEach(thread => {
                    commentByThread.delete(thread);
                    thread.dispose();
                });
                threadsByDocument.delete(key);
                commentStateByDocument.delete(key);
                updateVersionByDocument.delete(key);
            }
        }
    };

    const updateDecorations = async (
        editor: vscode.TextEditor,
        expandedCommentId?: string
    ) => {
        const documentKey = editor.document.uri.toString();
        pruneHiddenDocuments();
        const updateVersion = (updateVersionByDocument.get(documentKey) ?? 0) + 1;
        updateVersionByDocument.set(documentKey, updateVersion);
        const comments = await commentsForDocument(editor.document, commentManager);
        if (updateVersionByDocument.get(documentKey) !== updateVersion ||
            !vscode.window.visibleTextEditors.some(visible => visible.document.uri.toString() === documentKey)) {
            return;
        }
        const commentState = JSON.stringify(comments.map(({ comment, lineNumber, caution, resolvedAt, cautionHash, cautionLabel }) => ({
            id: comment.id,
            content: comment.content,
            lineNumber,
            caution,
            resolvedAt,
            cautionHash,
            cautionLabel
        })));

        if (commentStateByDocument.get(documentKey) === commentState) {
            return;
        }

        // Creating comment threads changes the visible editor set. Record the
        // new state first so that event cannot start another rebuild.
        commentStateByDocument.set(documentKey, commentState);
        const existingThreads = threadsByDocument.get(documentKey) ?? [];
        existingThreads.forEach(thread => {
            commentByThread.delete(thread);
            thread.dispose();
        });

        const markers: vscode.DecorationOptions[] = [];
        const resolvedMarkers: vscode.DecorationOptions[] = [];
        const warnings: vscode.DecorationOptions[] = [];
        const threads = comments.map(({ comment, lineNumber, caution, resolved, resolvedAt, cautionHash, cautionLabel }) => {
            const line = Math.min(Math.max(lineNumber - 1, 0), editor.document.lineCount - 1);
            const range = new vscode.Range(line, 0, line, 0);
            const body = new vscode.MarkdownString(caution
                ? `⚠️ This line changes in ${cautionLabel ?? (cautionHash ?? comment.hash).substring(0, 7)}\n\n${comment.content}`
                : `${resolvedAt ? `✅ Resolved in ${resolvedAt.substring(0, 7)}\n\n` : ''}${comment.content}`);
            const markerList = caution ? warnings : resolved ? resolvedMarkers : markers;
            markerList.push({ range, hoverMessage: body });
            const thread = controller.createCommentThread(editor.document.uri, range, [
                {
                    author: commentAuthor,
                    body,
                    mode: vscode.CommentMode.Preview
                }
            ]);
            thread.collapsibleState = comment.id === expandedCommentId
                ? vscode.CommentThreadCollapsibleState.Expanded
                : vscode.CommentThreadCollapsibleState.Collapsed;
            thread.canReply = false;
            const contextPrefix = diffContextForDocument(editor.document)
                ? 'code-review-comments'
                : 'code-review-comments-file';
            thread.contextValue = resolved || comment.completed ? `${contextPrefix}-resolved` : contextPrefix;
            commentByThread.set(thread, comment);
            return thread;
        });
        editor.setDecorations(commentMarker, markers);
        editor.setDecorations(resolvedMarker, resolvedMarkers);
        editor.setDecorations(warningMarker, warnings);

        if (threads.length === 0) {
            threadsByDocument.delete(documentKey);
        } else {
            threadsByDocument.set(documentKey, threads);
        }
    };

    return {
        updateDecorations,
        pruneHiddenDocuments,
        commentForThread: (thread: vscode.CommentThread): Comment | undefined =>
            commentByThread.get(thread),
        resolveHashForThread: (thread: vscode.CommentThread): string | undefined => {
            const document = vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === thread.uri.toString());
            const diff = document ? diffContextForDocument(document) : undefined;
            if (!diff) {
                return undefined;
            }
            return revisionFromUri(diff.modified) ?? (diff.modified.scheme === 'file' ? 'HEAD' : undefined);
        }
    };
}
