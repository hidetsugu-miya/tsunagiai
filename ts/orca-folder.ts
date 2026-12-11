// A-65: the home of a bot is a folder workspace of Orca, which a file call selects as `folder:{id}` in the place of a worktree's path. It is no place on this Mac's disk, so what needs a path (a git command, the preview server, a language server, a watch of the disk) is not offered for it.
export const folderWorktree = (workspaceId: string) => `folder:${workspaceId}`;

export const isFolderWorktree = (path: string) => path.startsWith("folder:");
