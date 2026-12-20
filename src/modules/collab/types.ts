import type { CollabServerEvent } from '@shared/collabContracts';

export interface CollabSelf {
  id: string;
  username: string;
  displayName: string;
}

export interface CollabSelectionInfo {
  fileId: string;
  start: number;
  end: number;
  quote: string;
}

export interface CollabEventEnvelope {
  seq: number;
  event: CollabServerEvent;
}
