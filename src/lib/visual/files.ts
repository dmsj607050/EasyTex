import type { Document } from '@/types';
import type { SourceRange } from '@shared/visualContracts';

/** Snapshot the current in-memory text files of a project for patch planning. */
export function snapshotProjectFiles(
  projectId: string,
  documents: Document[],
): { path: string; content: string }[] {
  return documents
    .filter((doc) => doc.projectId === projectId)
    .map((doc) => ({ path: doc.path, content: doc.content }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export type VisualTranslate = (key: string, vars?: Record<string, string | number>) => string;

/** Find the project document that backs a project-relative source path. */
export function findProjectDocument(
  projectId: string,
  documents: Document[],
  filePath: string,
): Document | undefined {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return documents.find((doc) => doc.projectId === projectId && doc.path === normalized);
}

export interface SourceLocation {
  file: string;
  line: number;
  start?: number;
  end?: number;
  range?: SourceRange;
}
