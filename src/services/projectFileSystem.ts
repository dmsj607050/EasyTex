import type {
  ImportFileInput,
  ImportFilesResult,
  ProjectFileEntry,
  WriteFileRequest,
} from '@shared/contracts';

/**
 * ProjectFileSystem — abstraction over real project storage.
 *
 * - LocalProjectFileSystem (V0.2 default when the loopback service is running):
 *   reads/writes real files on disk through the local service. This is what
 *   the real LaTeX compiler consumes.
 * - BrowserProjectFileSystem (fallback): localStorage-backed adapter retained
 *   from V0.1 so the app still supports file editing/import/export when the
 *   local service is unavailable. Real LaTeX compilation is unavailable in
 *   this mode.
 *
 * React components never touch localStorage or disk directly; they go through
 * the active adapter via lib/projectFiles.ts.
 */
export interface ProjectFileSystem {
  readonly id: 'local' | 'browser';
  readonly label: string;
  readonly persistent: boolean;
  readonly supportsCompile: boolean;
  listFiles(projectId: string, options?: { includeText?: boolean }): Promise<ProjectFileEntry[]>;
  readTextFile(projectId: string, path: string): Promise<string>;
  readAssetBlob(projectId: string, path: string): Promise<Blob>;
  writeFile(projectId: string, input: WriteFileRequest): Promise<ProjectFileEntry>;
  deleteFile(projectId: string, path: string): Promise<void>;
  renameFile(projectId: string, from: string, to: string): Promise<ProjectFileEntry>;
  importFiles(projectId: string, files: ImportFileInput[]): Promise<ImportFilesResult>;
  exportZip(projectId: string, filename?: string): Promise<{ filename: string; blob: Blob; count: number }>;
  deleteProject(projectId: string): Promise<void>;
}
