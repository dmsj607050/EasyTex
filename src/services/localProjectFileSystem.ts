import type {
  ImportFileInput,
  ImportFilesResult,
  ProjectFileEntry,
  WriteFileRequest,
} from '@shared/contracts';
import { isTextKind, fileKindFromPath } from '@shared/fileTypes';
import { errorMessage, getJson, serviceFetch } from './localServiceClient';
import type { ProjectFileSystem } from './projectFileSystem';

async function fetchRaw(projectId: string, filePath: string): Promise<Response> {
  return serviceFetch('/api/fs/projects/' + encodeURIComponent(projectId) + '/file?path=' + encodeURIComponent(filePath));
}

export const localProjectFileSystem: ProjectFileSystem = {
  id: 'local',
  label: 'Local filesystem',
  persistent: true,
  supportsCompile: true,

  async listFiles(projectId, options) {
    const data = await getJson<{ files: ProjectFileEntry[] }>(
      '/api/fs/projects/' + encodeURIComponent(projectId) + '/files' + (options?.includeText ? '?text=1' : ''),
    );
    return data.files ?? [];
  },

  async readTextFile(projectId, filePath) {
    const res = await fetchRaw(projectId, filePath);
    return res.text();
  },

  async readAssetBlob(projectId, filePath) {
    const res = await fetchRaw(projectId, filePath);
    return res.blob();
  },

  async writeFile(projectId, input: WriteFileRequest) {
    const data = await getJson<{ file: ProjectFileEntry }>('/api/fs/projects/' + encodeURIComponent(projectId) + '/file', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return data.file;
  },

  async deleteFile(projectId, filePath) {
    await getJson('/api/fs/projects/' + encodeURIComponent(projectId) + '/file?path=' + encodeURIComponent(filePath), {
      method: 'DELETE',
    });
  },

  async renameFile(projectId, from, to) {
    const data = await getJson<{ file: ProjectFileEntry }>('/api/fs/projects/' + encodeURIComponent(projectId) + '/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to }),
    });
    return data.file;
  },

  async importFiles(projectId, files: ImportFileInput[]) {
    return getJson<ImportFilesResult>('/api/fs/projects/' + encodeURIComponent(projectId) + '/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files }),
    });
  },

  async exportZip(projectId, filename) {
    const safeName = (filename || projectId).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'eastex-project';
    const res = await fetchRawExport(projectId, safeName);
    const blob = await res.blob();
    return { filename: safeName.endsWith('.zip') ? safeName : safeName + '.zip', blob, count: 0 };
  },

  async deleteProject(projectId) {
    await getJson('/api/fs/projects/' + encodeURIComponent(projectId), { method: 'DELETE' });
  },
};

async function fetchRawExport(projectId: string, name: string): Promise<Response> {
  try {
    return await serviceFetch('/api/fs/projects/' + encodeURIComponent(projectId) + '/export?name=' + encodeURIComponent(name));
  } catch (error) {
    throw new Error(errorMessage(error));
  }
}

export function localFileKindLabel(filePath: string): string {
  const kind = fileKindFromPath(filePath);
  if (isTextKind(kind)) return kind.toUpperCase();
  return kind.toUpperCase();
}
