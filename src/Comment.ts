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
    resolvedAt?: string;
}

export interface CommentTreeEntry extends Comment {
    diffHash?: string;
    diffParentHash?: string;
    caution?: boolean;
}

export interface CommitGroup {
    hash: string;
    repositoryRoot: string;
    comments: CommentTreeEntry[];
    message?: string;
}
