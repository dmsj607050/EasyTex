/**
 * EasyTex V0.4 — citation verification helpers.
 *
 * AI answers may only point at real, project-bound sources. Literature tool
 * results carry verified citations (chunkId + page + snippet). Model-authored
 * bracket citations such as [Paper Title, p.3] are checked against the project
 * literature library / reference metadata; anything that cannot be verified is
 * returned as an explicit "unverified" citation and surfaced to the user.
 */
import type { ProjectSnapshot, SourceCitation } from '../../shared/aiContracts';
import { listLiterature, getLiteratureChunks } from './literatureStore';
import type { DocumentChunk, LiteratureDocument } from '../../shared/aiContracts';

const TITLE_PAGE_RE = /\[([^\[\]\n]{3,160}?),\s*(?:p\.?|pp\.?|page|pages|第)\s*(\d+)(?:\s*页)?\]/g;
const EXPLICIT_UNVERIFIED_RE = /\[(?:unverified|fake|missing|cite-missing)\s*:\s*([^\]\n]{2,160})\]/gi;
const CN_TITLE_PAGE_RE = /【([^】\n]{2,120})[，,]\s*第?\s*(\d+)\s*页?】/g;

function norm(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\\[a-zA-Z]+\{([^{}]*)\}/g, '$1')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim();
}

function titleMatches(candidate: string, title: string): number {
  const a = norm(candidate);
  const b = norm(title);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 6 && b.includes(a)) return 0.95;
  if (b.length >= 6 && a.includes(b)) return 0.95;
  const aw = new Set(a.split(' ').filter((w) => w.length > 1));
  const bw = new Set(b.split(' ').filter((w) => w.length > 1));
  if (!aw.size || !bw.size) return 0;
  let shared = 0;
  for (const w of aw) if (bw.has(w)) shared += 1;
  return shared / Math.max(aw.size, bw.size);
}

export interface CitationVerificationContext {
  dataDir: string;
  projectId: string;
  snapshot?: ProjectSnapshot | null;
}

export interface CitationVerificationResult {
  citations: SourceCitation[];
  verified: SourceCitation[];
  unverified: SourceCitation[];
  notes: string[];
}

function docsFor(ctx: CitationVerificationContext): LiteratureDocument[] {
  try {
    const listed = listLiterature(ctx.dataDir, ctx.projectId) as unknown;
    if (Array.isArray(listed)) return listed as LiteratureDocument[];
    if (listed && typeof listed === 'object' && Array.isArray((listed as { documents?: unknown }).documents)) return (listed as { documents: LiteratureDocument[] }).documents;
    return [];
  } catch {
    return [];
  }
}

function chunksFor(ctx: CitationVerificationContext, literatureId: string): DocumentChunk[] {
  try {
    const got = getLiteratureChunks(ctx.dataDir, ctx.projectId, literatureId) as unknown;
    if (Array.isArray(got)) return got as DocumentChunk[];
    if (got && typeof got === 'object' && Array.isArray((got as { chunks?: unknown }).chunks)) return (got as { chunks: DocumentChunk[] }).chunks;
    return [];
  } catch {
    return [];
  }
}

export function verifyLiteratureCitation(
  ctx: CitationVerificationContext,
  input: { title: string; page?: number; snippet?: string; literatureId?: string },
): SourceCitation {
  const docs = docsFor(ctx);
  let best: { doc: LiteratureDocument; score: number } | null = null;
  for (const doc of docs) {
    if (input.literatureId && doc.id === input.literatureId) {
      best = { doc, score: 1 };
      break;
    }
    const score = titleMatches(input.title, doc.title);
    if (score >= 0.6 && (!best || score > best.score)) best = { doc, score };
  }
  if (best) {
    const page = input.page;
    const pageValid = page === undefined || (Number.isInteger(page) && page >= 1 && page <= best.doc.pageCount);
    if (!pageValid) {
      return {
        kind: 'literature',
        id: best.doc.id,
        label: best.doc.title,
        literatureId: best.doc.id,
        literatureTitle: best.doc.title,
        page,
        verified: false,
        note: '引用页码超出该文献的实际页数（' + best.doc.pageCount + ' 页），无法核实。',
      };
    }
    let snippet = input.snippet;
    if (!snippet && page !== undefined) {
      const chunks = chunksFor(ctx, best.doc.id);
      const hit = chunks.find((chunk) => chunk.page === page);
      snippet = hit ? hit.text.slice(0, 180) : undefined;
    }
    return {
      kind: 'literature',
      id: best.doc.id + (page ? ':p' + page : ''),
      label: best.doc.title,
      detail: page ? 'p.' + page : undefined,
      literatureId: best.doc.id,
      literatureTitle: best.doc.title,
      page,
      verified: true,
      ...(snippet ? { snippet } : {}),
    };
  }
  // Fall back to reference metadata (title present, page claim not verifiable).
  const ref = (ctx.snapshot?.references ?? []).find((item) => titleMatches(input.title, item.title) >= 0.7);
  if (ref) {
    return {
      kind: 'reference',
      id: ref.id,
      label: ref.title,
      detail: input.page ? 'p.' + input.page + '（页码未核实）' : undefined,
      verified: false,
      page: input.page,
      note: '该文献存在于项目参考文献元数据中，但尚未持久化 PDF 全文，页码/原文片段无法核实。',
    };
  }
  return {
    kind: 'unverified',
    id: 'unverified:' + norm(input.title).slice(0, 40) + (input.page ? ':' + input.page : ''),
    label: input.title,
    ...(input.page ? { detail: 'p.' + input.page } : {}),
    page: input.page,
    verified: false,
    note: '引用无法在项目文献库或参考文献列表中核实；模型可能引用了不存在的来源，请勿直接采用。',
  };
}

/**
 * Extract and verify model-authored citation markers in a final answer.
 * Verified tool citations and context citations are merged by the caller; this
 * function only validates bracket-style claims authored in the answer text.
 */
export function verifyAnswerCitations(content: string, ctx: CitationVerificationContext): CitationVerificationResult {
  const citations: SourceCitation[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const push = (citation: SourceCitation) => {
    const key = citation.kind + '|' + citation.id + '|' + (citation.page ?? '') + '|' + citation.label;
    if (seen.has(key)) return;
    seen.add(key);
    citations.push(citation);
  };
  const text = String(content ?? '');
  let match: RegExpExecArray | null;
  const explicit = new RegExp(EXPLICIT_UNVERIFIED_RE.source, 'gi');
  while ((match = explicit.exec(text))) {
    const citation = verifyLiteratureCitation(ctx, { title: match[1].trim() });
    push({ ...citation, verified: false, note: citation.note ?? '模型明确标注为未核实来源。' });
  }
  const en = new RegExp(TITLE_PAGE_RE.source, 'g');
  while ((match = en.exec(text))) {
    const citation = verifyLiteratureCitation(ctx, { title: match[1].trim(), page: Number(match[2]) });
    push(citation);
  }
  const cn = new RegExp(CN_TITLE_PAGE_RE.source, 'g');
  while ((match = cn.exec(text))) {
    const citation = verifyLiteratureCitation(ctx, { title: match[1].trim(), page: Number(match[2]) });
    push(citation);
  }
  const unverified = citations.filter((citation) => !citation.verified);
  if (unverified.length) {
    notes.push('模型回答中有 ' + unverified.length + ' 条引用无法核实，已标记为“未核实/证据不足”：' + unverified.slice(0, 3).map((c) => c.label).join('；'));
  }
  return { citations, verified: citations.filter((c) => c.verified), unverified, notes };
}

export function dedupeCitations(citations: SourceCitation[]): SourceCitation[] {
  const seen = new Set<string>();
  const out: SourceCitation[] = [];
  for (const citation of citations) {
    const key = citation.kind + '|' + citation.id + '|' + (citation.page ?? '') + '|' + (citation.chunkId ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(citation);
  }
  return out;
}

export function citationFromLiteratureHit(hit: {
  literatureId: string;
  literatureTitle: string;
  chunkId: string;
  page: number;
  section?: string;
  snippet?: string;
  text?: string;
}): SourceCitation {
  return {
    kind: 'literature',
    id: hit.chunkId,
    label: hit.literatureTitle,
    detail: 'p.' + hit.page + (hit.section ? ' · ' + hit.section : ''),
    verified: true,
    literatureId: hit.literatureId,
    literatureTitle: hit.literatureTitle,
    page: hit.page,
    chunkId: hit.chunkId,
    snippet: hit.snippet ?? (hit.text ? hit.text.slice(0, 180) : undefined),
  };
}
