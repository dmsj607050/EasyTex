import fs from 'node:fs';
import path from 'node:path';
import type { AcademicDataStatus, AcceptanceStatistic, ConferenceEdition, ConferenceSearchPage, ConferenceSearchQuery, DeadlineEvent, SourceRecord } from '../../shared/academicContracts';
import { normalizeDeadline, type RawDeadline } from './deadlineService';

const MCP_URL = 'https://ccfddl.com/mcp';
const CONFERENCE_DATA_URL = 'https://ccfddl.com/conference/allconf.json';
const ACCEPTANCE_DATA_URL = 'https://ccfddl.com/conference/allacc.json';
const PROVIDER_VERSION = 'ccfddl-mcp-1.2.0';
const TTL_MS = 15 * 60 * 1000;

type RpcEnvelope = { result?: { structuredContent?: Record<string, unknown>; content?: Array<{ type: string; text?: string }> }; error?: { message?: string } };
type Snapshot<T> = { value: T; fetchedAt: string; stale: boolean };

function parseSseJson(text: string): RpcEnvelope {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    try { return JSON.parse(line.slice(5).trim()) as RpcEnvelope; } catch { /* keep reading SSE frames */ }
  }
  throw new Error('CCFDDL returned no valid MCP message.');
}

function record(sourceId: string, sourceUrl: string, fetchedAt: string, rawValue?: unknown): SourceRecord {
  return { sourceId, sourceUrl, sourceType: 'community', retrievedAt: fetchedAt, updatedAt: null, sourceVersion: PROVIDER_VERSION, verificationStatus: 'partially-verified', provenance: 'Community-maintained CCFDDL dataset. Official conference links are supplied separately; consequential deadlines should be verified there.', rawValue };
}

function safeString(value: unknown): string | null { return typeof value === 'string' && value.trim() ? value : null; }
function safeInt(value: unknown): number | null { return typeof value === 'number' && Number.isInteger(value) ? value : null; }
function rankValue(value: unknown): string | null { return value === 'A' || value === 'B' || value === 'C' ? value : null; }

export class CcfddlProvider {
  readonly id = 'ccfddl';
  private catalog: Snapshot<ConferenceSearchPage> | null = null;
  private pending: Promise<Snapshot<ConferenceSearchPage>> | null = null;
  private latestStatus: AcademicDataStatus = { providerId: this.id, available: false, stale: null, fetchedAt: null, sourceUrl: MCP_URL };

  constructor(private readonly cacheFile?: string) {
    if (!cacheFile) return;
    try {
      const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as { value?: ConferenceSearchPage; fetchedAt?: string };
      if (saved.value && saved.fetchedAt && Array.isArray(saved.value.items)) {
        this.catalog = { value: { ...saved.value, stale: true }, fetchedAt: saved.fetchedAt, stale: true };
        this.latestStatus = { providerId: this.id, available: true, stale: true, fetchedAt: saved.fetchedAt, sourceUrl: MCP_URL };
      }
    } catch { /* missing or corrupt cache is treated as unavailable */ }
  }

  status(): AcademicDataStatus { return { ...this.latestStatus }; }

  private async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const response = await fetch(MCP_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }),
      signal,
    });
    if (!response.ok) throw new Error('CCFDDL request failed with HTTP ' + response.status + '.');
    const envelope = parseSseJson(await response.text());
    if (envelope.error) throw new Error(envelope.error.message || 'CCFDDL MCP returned an error.');
    const result = envelope.result;
    if (!result) throw new Error('CCFDDL MCP returned an empty result.');
    if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
    const text = result.content?.find((part) => part.type === 'text')?.text;
    if (!text) throw new Error('CCFDDL MCP response has no structured content.');
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('CCFDDL MCP response shape is invalid.');
    return parsed as Record<string, unknown>;
  }

  async getFilterOptions(signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.callTool('get_filter_options', {}, signal);
  }

  async search(query: ConferenceSearchQuery = {}, options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<ConferenceSearchPage> {
    const now = Date.now();
    if (!options.refresh && this.catalog && now - Date.parse(this.catalog.fetchedAt) < TTL_MS) return { ...this.catalog.value, stale: this.catalog.stale, fetchedAt: this.catalog.fetchedAt };
    if (!this.pending) {
      this.pending = this.fetchCatalog(options.signal).finally(() => { this.pending = null; });
    }
    try {
      const snapshot = await this.pending;
      this.catalog = snapshot;
      this.persist(snapshot);
      this.latestStatus = { providerId: this.id, available: true, stale: snapshot.stale, fetchedAt: snapshot.fetchedAt, sourceUrl: MCP_URL };
      return this.page(snapshot.value, query);
    } catch (error) {
      if (this.catalog) {
        const stale = { ...this.catalog.value, stale: true };
        this.latestStatus = { providerId: this.id, available: true, stale: true, fetchedAt: this.catalog.fetchedAt, sourceUrl: MCP_URL, error: error instanceof Error ? error.message : String(error) };
        return this.page(stale, query);
      }
      this.latestStatus = { providerId: this.id, available: false, stale: null, fetchedAt: null, sourceUrl: MCP_URL, error: error instanceof Error ? error.message : String(error) };
      throw error;
    }
  }

  async getConference(nameOrId: string, displayTimezone = 'UTC', signal?: AbortSignal): Promise<{ conference: Record<string, unknown>; source: SourceRecord; fetchedAt: string; stale: boolean }> {
    const raw = await this.callTool('get_conference', { name_or_id: nameOrId, display_timezone: displayTimezone, edition_limit: 20 }, signal);
    const fetchedAt = safeString(raw.fetched_at) ?? new Date().toISOString();
    return { conference: raw.conference && typeof raw.conference === 'object' ? raw.conference as Record<string, unknown> : raw, source: record('ccfddl', safeString(raw.source) ?? CONFERENCE_DATA_URL, fetchedAt, raw), fetchedAt, stale: raw.stale === true };
  }

  async upcoming(days: number, displayTimezone = 'UTC', signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.callTool('upcoming_deadlines', { days: Math.min(365, Math.max(1, Math.trunc(days))), limit: 50, display_timezone: displayTimezone }, signal);
  }

  private persist(snapshot: Snapshot<ConferenceSearchPage>): void {
    if (!this.cacheFile) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const temporary = this.cacheFile + '.tmp';
      fs.writeFileSync(temporary, JSON.stringify({ value: snapshot.value, fetchedAt: snapshot.fetchedAt }), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temporary, this.cacheFile);
    } catch { /* cache failures never invalidate fresh data */ }
  }

  private async fetchCatalog(signal?: AbortSignal): Promise<Snapshot<ConferenceSearchPage>> {
    const first = await this.callTool('search_conferences', { limit: 50, offset: 0 }, signal);
    const fetchedAt = safeString(first.fetched_at) ?? new Date().toISOString();
    const sourceUrl = safeString(first.source) ?? CONFERENCE_DATA_URL;
    const declaredTotal = safeInt(first.total) ?? (Array.isArray(first.results) ? first.results.length : 0);
    const rawItems: unknown[] = Array.isArray(first.results) ? [...first.results] : [];
    let expectedTotal = declaredTotal;
    let nextOffset = safeInt(first.next_offset);
    let previousOffset = 0;
    let pages = 1;
    while (nextOffset !== null && pages < 100) {
      if (nextOffset <= previousOffset) break;
      previousOffset = nextOffset;
      const page = await this.callTool('search_conferences', { limit: 50, offset: nextOffset }, signal);
      if (!Array.isArray(page.results) || page.results.length === 0) break;
      rawItems.push(...page.results);
      expectedTotal = Math.max(expectedTotal, safeInt(page.total) ?? 0);
      const candidate = safeInt(page.next_offset);
      nextOffset = candidate !== null && candidate > previousOffset ? candidate : null;
      pages += 1;
    }
    const items = rawItems.map((item) => this.normalizeEdition(item, fetchedAt, sourceUrl)).filter((item): item is ConferenceEdition => item !== null);
    const uniqueItems = Array.from(new Map(items.map((item) => [item.id, item])).values());
    const value: ConferenceSearchPage = {
      items: uniqueItems,
      total: Math.max(uniqueItems.length, expectedTotal),
      offset: 0,
      limit: 50,
      nextOffset: null,
      stale: first.stale === true,
      fetchedAt,
      source: record('ccfddl', sourceUrl, fetchedAt, { source: first.source, acceptance_data: first.acceptance_data, catalogPages: pages, expectedTotal: expectedTotal, normalizedTotal: uniqueItems.length }),
    };
    return { value, fetchedAt, stale: value.stale };
  }

  private page(snapshot: ConferenceSearchPage, query: ConferenceSearchQuery): ConferenceSearchPage {
    const offset = Math.max(0, Math.trunc(query.offset ?? 0));
    const limit = Math.min(50, Math.max(1, Math.trunc(query.limit ?? 50)));
    const filtered = snapshot.items.filter((edition) => {
      if (query.query && !(edition.title + ' ' + edition.description + ' ' + edition.id).toLowerCase().includes(query.query.toLowerCase())) return false;
      if (query.category && edition.category !== query.category) return false;
      if (query.ccfRank && edition.ccfRank !== query.ccfRank) return false;
      if (query.year && edition.year !== query.year) return false;
      return true;
    });
    const items = filtered.slice(offset, offset + limit);
    const next = offset + items.length < filtered.length ? offset + items.length : null;
    return { ...snapshot, items, total: filtered.length, offset, limit, nextOffset: next };
  }

  private normalizeEdition(value: unknown, fetchedAt: string, sourceUrl: string): ConferenceEdition | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    const edition = safeString(raw.latest_edition);
    const seriesKey = safeString(raw.conference_key);
    const title = safeString(raw.title);
    if (!edition || !seriesKey || !title) return null;
    const statsRaw = raw.latest_acceptance_rate && typeof raw.latest_acceptance_rate === 'object' ? raw.latest_acceptance_rate as Record<string, unknown> : null;
    const statsSourceUrl = statsRaw ? safeString(statsRaw.source) : null;
    const acceptanceRates: AcceptanceStatistic[] = statsRaw && statsSourceUrl && safeInt(statsRaw.year) !== null ? [{
      year: safeInt(statsRaw.year)!, submitted: safeInt(statsRaw.submitted), accepted: safeInt(statsRaw.accepted),
      rate: typeof statsRaw.rate === 'number' && Number.isFinite(statsRaw.rate) ? statsRaw.rate : null,
      label: safeString(statsRaw.label), source: record('ccfddl-acceptance', statsSourceUrl, fetchedAt, statsRaw), dataIssues: [],
    }] : [];
    const fields = raw.rank && typeof raw.rank === 'object' ? raw.rank as Record<string, unknown> : {};
    const category = safeString(raw.category) ?? '';
    const source = record('ccfddl', sourceUrl, fetchedAt, raw);
    const deadlines: DeadlineEvent[] = [];
    return {
      id: edition,
      seriesKey,
      title,
      description: safeString(raw.description) ?? '',
      year: safeInt(raw.year),
      category,
      ccfRank: rankValue(fields.ccf) as ConferenceEdition['ccfRank'],
      coreRank: safeString(fields.core),
      thcplRank: safeString(fields.thcpl),
      website: safeString(raw.website),
      venueUrl: safeString(raw.venue_url),
      place: safeString(raw.place),
      dateText: safeString(raw.date),
      deadlines,
      acceptanceRates,
      dblp: safeString(raw.dblp),
      sources: [source, ...acceptanceRates.map((stat) => stat.source)],
      stale: raw.stale === true,
      fetchedAt,
    };
  }
}

export function normalizeConferenceDetail(raw: Record<string, unknown>, fetchedAt: string, sourceUrl: string, displayTimezone = 'UTC'): ConferenceEdition[] {
  const conference = raw.conference && typeof raw.conference === 'object' ? raw.conference as Record<string, unknown> : raw;
  const seriesKey = safeString(conference.conference_key) ?? '';
  const title = safeString(conference.title) ?? '';
  const source = record('ccfddl', safeString(raw.source) ?? sourceUrl, fetchedAt, conference);
  const editions = Array.isArray(conference.editions) ? conference.editions : [];
  return editions.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const edition = entry as Record<string, unknown>;
    const id = safeString(edition.edition);
    const year = safeInt(edition.year);
    if (!id || year === null) return [];
    const rank = edition.rank && typeof edition.rank === 'object' ? edition.rank as Record<string, unknown> : {};
    const deadlines: DeadlineEvent[] = Array.isArray(edition.deadlines) ? (edition.deadlines as RawDeadline[]).map((d) => normalizeDeadline(d, id, fetchedAt, displayTimezone, source.sourceUrl)).filter((d): d is DeadlineEvent => d !== null) : [];
    const stats = Array.isArray(edition.recent_acceptance_rates) ? edition.recent_acceptance_rates : [];
    const acceptanceRates = stats.flatMap((stat) => {
      if (!stat || typeof stat !== 'object') return [];
      const s = stat as Record<string, unknown>;
      const url = safeString(s.source);
      const y = safeInt(s.year);
      if (!url || y === null) return [];
      return [{ year: y, submitted: safeInt(s.submitted), accepted: safeInt(s.accepted), rate: typeof s.rate === 'number' && Number.isFinite(s.rate) ? s.rate : null, label: safeString(s.label), source: record('ccfddl-acceptance', url, fetchedAt, s), dataIssues: Array.isArray(s.data_issues) ? s.data_issues.map(String) : [] }];
    });
    return [{
      id, seriesKey: safeString(edition.conference_key) ?? seriesKey, title: safeString(edition.conference) ?? title,
      description: safeString(conference.description) ?? '', year, category: safeString(edition.category) ?? safeString(conference.category) ?? '',
      ccfRank: rankValue(rank.ccf) as ConferenceEdition['ccfRank'], coreRank: safeString(rank.core), thcplRank: safeString(rank.thcpl),
      website: safeString(edition.website), venueUrl: safeString(edition.venue_url), place: safeString(edition.place), dateText: safeString(edition.date),
      deadlines, acceptanceRates, dblp: safeString(conference.dblp), sources: [source, ...deadlines.map((d) => d.source), ...acceptanceRates.map((s) => s.source)],
      stale: raw.stale === true, fetchedAt,
    } satisfies ConferenceEdition];
  });
}

export const CCFDDL_SOURCE = { id: 'ccfddl', mcpUrl: MCP_URL, conferenceDataUrl: CONFERENCE_DATA_URL, acceptanceDataUrl: ACCEPTANCE_DATA_URL, version: PROVIDER_VERSION } as const;
