import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';
import { Comment } from './Comment';
import { CommentLineTrace, getWorktreeLineNumber as traceWorktreeLineNumber, isCommitAncestor as traceCommitAncestor, resolveCommitHash, traceCommentLine } from './commentHistory';

const execPromise = promisify(exec);
const execFilePromise = promisify(execFile);

export class CommentManager {
    private comments: Comment[] = [];
    private storagePath: string | undefined;
    private readonly lineHistory = new Map<string, Promise<CommentLineTrace | undefined>>();

    constructor() {
        if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
            this.storagePath = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.vscode', 'diff-comments.yaml');
        }
        this.loadComments();
    }

    private loadComments() {
        try {
            if (this.storagePath && fs.existsSync(this.storagePath)) {
                const data = fs.readFileSync(this.storagePath, 'utf8');
                this.comments = yaml.load(data) as Comment[];
            }
        } catch (error) {
            console.error('Error loading comments:', error);
        }
    }

    private saveComments() {
        try {
            if (this.storagePath) {
                const dir = path.dirname(this.storagePath);
                if (!fs.existsSync(dir)) {
                    fs.mkdirSync(dir, { recursive: true });
                }
                fs.writeFileSync(this.storagePath, yaml.dump(this.comments));
            }
        } catch (error) {
            console.error('Error saving comments:', error);
        }
    }

    public addComment(comment: Comment) {
        this.comments.push(comment);
        this.saveComments();
    }

    public getComments(): Comment[] {
        return this.comments.sort((a, b) => {
            if (a.completed === b.completed) {
                // Convert ISO strings to Date objects for comparison
                const dateA = new Date(a.createdAt);
                const dateB = new Date(b.createdAt);
                return dateB.getTime() - dateA.getTime();
            }
            return a.completed ? 1 : -1;
        });
    }

    public async getLineHistory(comment: Comment, targetHash: string): Promise<CommentLineTrace | undefined> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return undefined;
        }
        const repositoryRoot = path.resolve(workspaceRoot, comment.repositoryRoot);
        try {
            const resolvedTarget = await resolveCommitHash(repositoryRoot, targetHash);
            const key = `${repositoryRoot}\0${comment.fileName}\0${comment.hash}\0${resolvedTarget}\0${comment.lineNumber}`;
            let history = this.lineHistory.get(key);
            if (!history) {
                history = traceCommentLine(repositoryRoot, comment.fileName, comment.hash, resolvedTarget, comment.lineNumber);
                this.lineHistory.set(key, history);
            }
            return await history;
        } catch (error) {
            console.error(`Unable to trace comment ${comment.id} through Git history:`, error);
            return undefined;
        }
    }

    public async resolveCommit(comment: Comment, revision: string): Promise<string | undefined> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return undefined;
        }
        try {
            return await resolveCommitHash(path.resolve(workspaceRoot, comment.repositoryRoot), revision);
        } catch (error) {
            console.error(`Unable to resolve commit ${revision} for comment ${comment.id}:`, error);
            return undefined;
        }
    }

    public async isCommitAncestor(comment: Comment, ancestor: string, descendant: string): Promise<boolean> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return false;
        }
        try {
            const repositoryRoot = path.resolve(workspaceRoot, comment.repositoryRoot);
            return await traceCommitAncestor(repositoryRoot, ancestor, descendant);
        } catch (error) {
            console.error(`Unable to compare commits for comment ${comment.id}:`, error);
            return false;
        }
    }

    public async getCommitParentHash(repositoryRoot: string, hash: string): Promise<string | undefined> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return undefined;
        }
        try {
            const repositoryPath = path.resolve(workspaceRoot, repositoryRoot);
            const { stdout } = await execFilePromise('git', ['show', '-s', '--format=%P', hash], { cwd: repositoryPath });
            return stdout.trim().split(/\s+/)[0] || undefined;
        } catch (error) {
            console.error(`Unable to read parent for commit ${hash}:`, error);
            return undefined;
        }
    }

    public async getWorktreeLineNumber(comment: Comment, headLineNumber: number): Promise<number | undefined> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return undefined;
        }
        const repositoryRoot = path.resolve(workspaceRoot, comment.repositoryRoot);
        try {
            return await traceWorktreeLineNumber(repositoryRoot, comment.fileName, headLineNumber);
        } catch (error) {
            console.error(`Unable to map comment ${comment.id} into the worktree:`, error);
            return undefined;
        }
    }

    public async getCommitSubject(repositoryRoot: string, hash: string): Promise<string | undefined> {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return undefined;
        }

        try {
            const repositoryPath = path.resolve(workspaceRoot, repositoryRoot);
            const { stdout } = await execFilePromise('git', ['show', '-s', '--format=%s', hash], { cwd: repositoryPath });
            return stdout.trim() || undefined;
        } catch (error) {
            console.error(`Unable to read subject for commit ${hash}:`, error);
            return undefined;
        }
    }

    public deleteComment(id: string) {
        this.comments = this.comments.filter(comment => comment.id !== id);
        this.saveComments();
    }

    public updateComment(updatedComment: Comment) {
        const index = this.comments.findIndex(comment => comment.id === updatedComment.id);
        if (index !== -1) {
            this.comments[index] = updatedComment;
            this.saveComments();
        }
    }

    public deleteAllComments() {
        this.comments = [];
        this.saveComments();
    }

    public toggleAllCommentsCompleted() {
        const allCompleted = this.comments.every(comment => comment.completed);
        this.comments.forEach(comment => {
            comment.completed = !allCompleted;
            if (comment.completed) {
                comment.resolvedAt = comment.hash;
            } else {
                delete comment.resolvedAt;
            }
        });
        this.saveComments();
    }

    public async getBlameCommitForLine(fileUri: vscode.Uri, lineNumber: number): Promise<{ commitHash: string; parentHash: string; repositoryRoot: string } | undefined> {
        try {
            const gitExtension = vscode.extensions.getExtension('vscode.git');
            if (!gitExtension) {
                vscode.window.showWarningMessage('Git extension not found.');
                return undefined;
            }
            const git = gitExtension.exports;
            const api = git.getAPI(1);

            const repo = api.getRepository(fileUri);
            if (!repo) {
                vscode.window.showWarningMessage('No Git repository found for the current file.');
                return undefined;
            }

            const repoRoot = repo.rootUri.fsPath;
            const relativeFilePath = path.relative(repoRoot, fileUri.fsPath);

            const command = `git blame --porcelain -L ${lineNumber},${lineNumber} "${relativeFilePath}"`;
            const { stdout, stderr } = await execPromise(command, { cwd: repoRoot });

            if (stderr) {
                vscode.window.showErrorMessage(`Git blame error: ${stderr}`);
                return undefined;
            }

            const lines = stdout.split('\n');
            if (lines.length > 0) {
                const commitHash = lines[0].split(' ')[0];
                let parentHash = '';

                try {
                    const commit = await repo.getCommit(commitHash);
                    if (commit && commit.parents.length > 0) {
                        parentHash = commit.parents[0];
                    }
                } catch (err) {
                    // If getting commit details fails, parentHash remains empty
                    console.error(`Failed to get parent commit for blame hash ${commitHash}:`, err);
                }

                return { commitHash, parentHash, repositoryRoot: repoRoot };
            }
        } catch (error) {
            console.error('Error in getBlameCommitForLine:', error);
            vscode.window.showErrorMessage('Failed to get blame information.');
        }
        return undefined;
    }


}
