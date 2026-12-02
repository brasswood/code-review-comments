import * as vscode from 'vscode';
import * as path from 'path';
import { CommentManager } from './CommentManager';
import { Comment, CommentTreeEntry } from './Comment';
import { CommentProvider } from './CommentProvider';
import { DiffContentProvider } from './DiffContentProvider';
import { v4 as uuidv4 } from 'uuid';
import { formatTimestampWithTimezone } from './utils/time';
import { getGitInfoForUri } from './gitUtils';
import { setupDecorations } from './decorations';

export function activate(context: vscode.ExtensionContext) {

    const commentManager = new CommentManager();
    const commentProvider = new CommentProvider(
        commentManager.getComments(),
        commentManager.getCommitSubject.bind(commentManager),
        commentManager.getLineHistory.bind(commentManager),
        commentManager.getCommitParentHash.bind(commentManager),
        commentManager.isCommitAncestor.bind(commentManager)
    );

    vscode.window.registerTreeDataProvider('code-review-comments-view', commentProvider);

    const { updateDecorations, pruneHiddenDocuments, commentForThread, resolveHashForThread } = setupDecorations(context, commentManager);

    const commentForCommandTarget = (target: unknown): Comment | undefined => {
        if (typeof target !== 'object' || target === null) {
            return undefined;
        }

        const comment = target as Partial<Comment>;
        if (typeof comment.id === 'string' && typeof comment.content === 'string') {
            return commentManager.getComments().find(saved => saved.id === comment.id) ?? comment as Comment;
        }

        const thread = 'thread' in target
            ? (target as { thread: vscode.CommentThread }).thread
            : target as vscode.CommentThread;
        return commentForThread(thread);
    };

    const threadForCommandTarget = (target: unknown): vscode.CommentThread | undefined => {
        if (typeof target !== 'object' || target === null) {
            return undefined;
        }
        if ('thread' in target) {
            return (target as { thread: vscode.CommentThread }).thread;
        }
        return 'uri' in target && 'comments' in target ? target as vscode.CommentThread : undefined;
    };

    const treeEntryForCommandTarget = (target: unknown): Partial<CommentTreeEntry> | undefined => {
        if (typeof target !== 'object' || target === null || !('diffHash' in target)) {
            return undefined;
        }
        return target as Partial<CommentTreeEntry>;
    };

    const refreshView = (expandedCommentId?: string) => {
        commentProvider.refresh(commentManager.getComments());
        for (const editor of vscode.window.visibleTextEditors) {
            updateDecorations(editor, expandedCommentId);
        }
    };

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.addComment', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            return;
        }

        const position = editor.selection.active;
        const commentText = await vscode.window.showInputBox({ prompt: 'Enter your comment' });
        if (!commentText) {
            return;
        }

        let commitHash: string;
        let parentHash: string;
        let relativeFileName: string;
        let repositoryRoot: string;

        if (editor.document.uri.scheme === 'git' || editor.document.uri.scheme === 'git-graph') {
            // Read revisions from the modified side of a Git or Git Graph diff.
            const tabInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
            const originalUri = editor.document.uri.scheme === 'git-graph' &&
                tabInput instanceof vscode.TabInputTextDiff &&
                tabInput.modified.toString() === editor.document.uri.toString()
                ? tabInput.original
                : undefined;
            const gitInfo = await getGitInfoForUri(editor.document.uri, originalUri);
            if (!gitInfo) {
                return;
            }
            commitHash = gitInfo.commitHash;
            parentHash = gitInfo.parentHash;
            relativeFileName = gitInfo.relativeFileName;
            repositoryRoot = gitInfo.repositoryRoot;

        } else if (editor.document.uri.scheme === 'file') {
            // Adding comment from a regular file editor
            const blameResult = await commentManager.getBlameCommitForLine(editor.document.uri, position.line + 1);
            if (!blameResult) {
                vscode.window.showErrorMessage('Could not get Git blame information for the current line.');
                return;
            }
            commitHash = blameResult.commitHash;
            parentHash = blameResult.parentHash;
            relativeFileName = path.relative(blameResult.repositoryRoot, editor.document.fileName);
            repositoryRoot = blameResult.repositoryRoot;
        } else {
            // Handle other schemes if necessary, or show an error
            vscode.window.showErrorMessage(`Unsupported document scheme: ${editor.document.uri.scheme}`);
            return;
        }

        const newComment: Comment = {
            id: uuidv4(),
            content: commentText,
            fileName: relativeFileName,
            repositoryRoot: path.relative(vscode.workspace.workspaceFolders?.[0].uri.fsPath ?? '', repositoryRoot),
            lineNumber: position.line + 1,
            hash: commitHash,
            parentHash: parentHash,
            createdAt: formatTimestampWithTimezone(new Date()),
            completed: false
        };
        commentManager.addComment(newComment);
        refreshView();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.deleteComment', (target: unknown) => {
        const comment = commentForCommandTarget(target);
        if (!comment) {
            return;
        }
        commentManager.deleteComment(comment.id);
        refreshView();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.refresh', () => {
        refreshView();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.deleteAllComments', async () => {
        const confirm = await vscode.window.showWarningMessage(
            'Are you sure you want to delete all comments? This action cannot be undone.',
            { modal: true },
            'Delete All'
        );
        if (confirm === 'Delete All') {
            commentManager.deleteAllComments();
            refreshView();
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.toggleAllCommentsCompleted', () => {
        commentManager.toggleAllCommentsCompleted();
        refreshView();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.toggleCompleted', (target: unknown) => {
        const comment = commentForCommandTarget(target);
        if (!comment) {
            return;
        }
        const entry = treeEntryForCommandTarget(target);
        if (comment.completed && entry?.caution && entry.diffHash && comment.resolvedAt !== entry.diffHash) {
            comment.resolvedAt = entry.diffHash;
        } else if (comment.completed) {
            comment.completed = false;
            delete comment.resolvedAt;
        } else {
            comment.completed = true;
            comment.resolvedAt = entry?.diffHash ?? comment.hash;
        }
        commentManager.updateComment(comment);
        refreshView();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.resolveComment', async (target: unknown) => {
        const comment = commentForCommandTarget(target);
        const thread = threadForCommandTarget(target);
        const revision = thread ? resolveHashForThread(thread) : undefined;
        if (!comment || comment.completed || !revision) {
            return;
        }
        const resolvedAt = await commentManager.resolveCommit(comment, revision);
        if (!resolvedAt) {
            return;
        }
        comment.completed = true;
        comment.resolvedAt = resolvedAt;
        commentManager.updateComment(comment);
        refreshView();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.editComment', async (target: unknown) => {
        const comment = commentForCommandTarget(target);
        if (!comment) {
            return;
        }
        const newCommentText = await vscode.window.showInputBox({ value: comment.content, prompt: 'Edit your comment' });
        if (newCommentText) {
            comment.content = newCommentText;
            commentManager.updateComment(comment);
            refreshView(comment.id);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('code-review-comments.showDiff', async (target: Comment | CommentTreeEntry) => {
        const comment = target as Comment;
        const entry = target as CommentTreeEntry;
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            vscode.window.showErrorMessage('No workspace folder open.');
            return;
        }

        const repositoryRoot = path.join(workspaceFolder.uri.fsPath, comment.repositoryRoot);
        const absoluteFileName = path.join(repositoryRoot, comment.fileName);

        const relativeFilePathForTitle = vscode.workspace.asRelativePath(absoluteFileName);

        const fileUri = vscode.Uri.file(absoluteFileName);
        const gitUriForRevision = (ref: string) => vscode.Uri.from({
            scheme: 'git',
            path: fileUri.path,
            query: JSON.stringify({ path: absoluteFileName, ref })
        });
        const parentHash = entry?.diffParentHash ?? comment.parentHash;
        const hash = entry?.diffHash ?? comment.hash;
        const lineNumber = entry?.lineNumber ?? comment.lineNumber;
        const originalUri = gitUriForRevision(parentHash);
        const modifiedUri = gitUriForRevision(hash);

        const shortParent = parentHash && parentHash.length >= 7 ? parentHash.substring(0, 7) : (parentHash || 'n/a');
        const shortHash = hash && hash.length >= 7 ? hash.substring(0, 7) : (hash || 'n/a');
        const title = `Diff: ${relativeFilePathForTitle} (${shortParent}..${shortHash})`;

        // Add selection to jump to the line in the modified (right) file of the diff view
        const options: vscode.TextDocumentShowOptions = {
            preview: true,
            selection: new vscode.Range(lineNumber - 1, 0, lineNumber - 1, 0)
        };

        await vscode.commands.executeCommand('vscode.diff', originalUri, modifiedUri, title, options);
    }));

    // Register the DiffContentProvider
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(DiffContentProvider.scheme, new DiffContentProvider()));

    // Setup decorations
    // Initial decoration update for all visible editors
    vscode.window.visibleTextEditors.forEach(editor => updateDecorations(editor));

    // Update decorations when the active editor changes
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor => {
        if (editor) {
            updateDecorations(editor);
        }
    }));

    // Update decorations when a document is saved (relevant for regular files)
    context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(document => {
        const editor = vscode.window.visibleTextEditors.find(e => e.document === document);
        if (editor) {
            updateDecorations(editor);
        }
    }));

    // Update decorations when visible text editors change (e.g., opening/closing diff views)
    context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(editors => {
        pruneHiddenDocuments();
        editors.forEach(editor => updateDecorations(editor));
    }));
}

export function deactivate() {}
