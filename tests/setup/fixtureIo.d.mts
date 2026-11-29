export declare const REPO_ROOT: string;
export declare function resolveRepoPath(...segments: string[]): string;
export declare function repoPathExists(...segments: string[]): boolean;
export declare function readRepoTextFile(...segments: string[]): string;
export declare function readRepoJsonFile<T = unknown>(...segments: string[]): T;
export declare function listRepoDir(...segments: string[]): string[];
