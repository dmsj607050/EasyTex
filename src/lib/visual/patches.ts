/**
 * EasyTex V0.3 — browser-side layout patch planning adapter.
 *
 * `DocumentObjectMap.model` now carries the server-built POM, so no LaTeX parser
 * is imported in the browser bundle. `buildLayoutPatches` is pure string/range
 * logic and safe in Vite.
 */
import { buildLayoutPatches } from '@shared/layoutPatches';
import type {
  DocumentObjectMap,
  LayoutIntent,
  LayoutIntentSummary,
  ParsedFloatObject,
  SourcePatch,
} from '@shared/visualContracts';

export interface LayoutPlan {
  patches: SourcePatch[];
  summary: string;
  intentSummary: LayoutIntentSummary | null;
  violations: string[];
  warnings: string[];
  noop: boolean;
  error?: string;
}

export interface PlanLayoutInput {
  map: DocumentObjectMap;
  files: { path: string; content: string }[];
  objectId: string;
  intent: LayoutIntent;
}

const EMPTY_PLAN: LayoutPlan = {
  patches: [],
  summary: '',
  intentSummary: null,
  violations: [],
  warnings: [],
  noop: true,
};

export function findPomFloat(map: DocumentObjectMap | null, objectId: string): ParsedFloatObject | null {
  if (!map || !map.model) return null;
  return map.model.objects.find((item) => item.id === objectId) ?? null;
}

/** Dry-run patch planning against the map's POM snapshot + current in-memory files. */
export function planLayoutPatches(input: PlanLayoutInput): LayoutPlan {
  const { map, files, objectId, intent } = input;
  if (!map || !map.model) {
    return { ...EMPTY_PLAN, violations: ['Object map has no paper model snapshot.'] };
  }
  const pom = findPomFloat(map, objectId);
  if (!pom) {
    return { ...EMPTY_PLAN, violations: ['Object not found in paper model: ' + objectId] };
  }
  try {
    const result = buildLayoutPatches({ model: map.model, files, objectId, intent });
    return {
      patches: result.patches ?? [],
      summary: result.summary ?? '',
      intentSummary: result.intentSummary ?? null,
      violations: result.violations ?? [],
      warnings: result.warnings ?? [],
      noop: Boolean(result.noop),
    };
  } catch (error) {
    return {
      ...EMPTY_PLAN,
      violations: [error instanceof Error ? error.message : String(error)],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function uniqueMessages(messages: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const message of messages) {
    const text = (message ?? '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}
