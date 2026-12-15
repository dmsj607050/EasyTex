import type { SyncForwardRequest, SyncForwardResult, SyncReverseRequest, SyncReverseResult } from '@shared/contracts';
import { synctexForwardRequest, synctexReverseRequest } from './localServiceClient';

/**
 * SourceMappingService — abstraction for source <-> typeset position mapping.
 * SyncTeX only gives layout positions, not semantic paper objects (figures,
 * equations, paragraphs); object-level interactions can build on this
 * interface later.
 *
 * Coordinates in this interface are PDF points (1/72 inch) with the origin at
 * the TOP-LEFT of the page (the coordinate space of the synctex CLI).
 */
export interface SourceMappingService {
  readonly id: string;
  readonly isReal: boolean;
  forward(input: SyncForwardRequest): Promise<SyncForwardResult>;
  reverse(input: SyncReverseRequest): Promise<SyncReverseResult>;
}

export const localSynctexService: SourceMappingService = {
  id: 'eastex-local-synctex',
  isReal: true,
  forward: (input) => synctexForwardRequest(input),
  reverse: (input) => synctexReverseRequest(input),
};

export function getSourceMappingService(): SourceMappingService {
  return localSynctexService;
}
