export interface Comment {
    id: string;
    content: string;
    fileName: string;
    repositoryRoot: string;
    lineNumber: number;
    hash: string;
    parentHash: string;
    createdAt: string;
    completed: boolean;
}

export interface CommentTreeEntry {
    comment: Comment;
    lineNumber: number;
    diffHash: string;
    diffParentHash: string;
    caution: boolean;
}

export interface CommitGroup {
    hash: string;
    repositoryRoot: string;
    comments: CommentTreeEntry[];
    message?: string;
}
