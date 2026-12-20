import { describe, expect, it } from 'vitest';
import { CcfddlProvider, normalizeConferenceDetail } from './ccfddlProvider';
import { normalizeDeadline, localDayKey } from './deadlineService';

const SOURCE = 'https://ccfddl.com/conference/allconf.json';
const FETCHED = '2026-12-19T08:09:03.000Z';

describe('academic deadline normalization', () => {
  it('preserves AoE source time and its exact UTC instant', () => {
    const event = normalizeDeadline({ kind: 'deadline', round: 1, local_time: '2027-01-01 23:59:59', timezone: 'UTC-12', utc_time: '2027-01-02T11:59:59.000Z', display_time: '2027-01-02 19:59:59', display_timezone: 'Asia/Shanghai' }, 'cvpr27', FETCHED, 'Asia/Shanghai', SOURCE);
    expect(event?.localTime).toBe('2027-01-01 23:59:59');
    expect(event?.timezone).toBe('UTC-12');
    expect(event?.utcTime).toBe('2027-01-02T11:59:59.000Z');
    expect(event?.timeStatus).toBe('official-instant');
  });

  it('does not invent an instant for TBD or date-only values', () => {
    const tbd = normalizeDeadline({ kind: 'deadline', local_time: 'TBD', timezone: 'AoE' }, 'x', FETCHED, 'UTC', SOURCE);
    const date = normalizeDeadline({ kind: 'deadline', local_time: '2027-05-01' }, 'x', FETCHED, 'UTC', SOURCE);
    expect(tbd?.utcTime).toBeNull();
    expect(tbd?.timeStatus).toBe('unknown');
    expect(date?.utcTime).toBeNull();
    expect(date?.timeStatus).toBe('official-date');
  });

  it('rejects unknown deadline kinds and safely renders local calendar day across timezone', () => {
    expect(normalizeDeadline({ kind: 'made_up' }, 'x', FETCHED, 'UTC', SOURCE)).toBeNull();
    expect(localDayKey('2027-01-02T11:59:59Z', 'Asia/Shanghai')).toBe('2027-01-02');
    expect(localDayKey('2027-01-02T11:59:59Z', 'Not/AZone')).toBeNull();
  });
});

describe('CCFDDL provider paging and caching', () => {
  it('fetches all MCP pages once, then filters and paginates the cached catalog', async () => {
    const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: URL | RequestInfo, init?: RequestInit) => {
      const rpc = JSON.parse(String(init?.body)) as { params: { name: string; arguments: Record<string, unknown> } };
      calls.push(rpc.params);
      const offset = Number(rpc.params.arguments.offset ?? 0);
      const results = offset === 0
        ? [{ conference_key: 'AI/cvpr', title: 'CVPR', latest_edition: 'cvpr27', year: 2027, category: 'AI', rank: { ccf: 'A' } }]
        : [{ conference_key: 'AI/iccv', title: 'ICCV', latest_edition: 'iccv27', year: 2027, category: 'AI', rank: { ccf: 'A' } }];
      const payload = { jsonrpc: '2.0', id: 1, result: { structuredContent: { results, total: 2, offset, limit: 1, next_offset: offset === 0 ? 1 : null, source: SOURCE, fetched_at: FETCHED } } };
      return new Response(`data: ${JSON.stringify(payload)}\\n\\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    try {
      const provider = new CcfddlProvider();
      const first = await provider.search({ query: 'cvpr', limit: 1 });
      const second = await provider.search({ offset: 1, limit: 1 });
      expect(first.items.map((item) => item.title)).toEqual(['CVPR']);
      expect(second.items.map((item) => item.title)).toEqual(['ICCV']);
      expect(calls).toHaveLength(2);
      expect(calls.map((call) => call.arguments.offset)).toEqual([0, 1]);
      expect(second.total).toBe(2);
    } finally { globalThis.fetch = originalFetch; }
  });
});

describe('CCFDDL detail normalization', () => {
  it('preserves editions, round events and source provenance', () => {
    const editions = normalizeConferenceDetail({
      source: SOURCE, stale: false,
      conference: { conference_key: 'AI/cvpr', title: 'CVPR', description: 'Vision conference', dblp: 'cvpr', editions: [{
        conference_key: 'AI/cvpr', conference: 'CVPR', edition: 'cvpr27', year: 2027, category: 'AI',
        rank: { ccf: 'A', core: 'A*', thcpl: 'A' }, website: 'https://cvpr.thecvf.com/Conferences/2027',
        date: 'June 22-24, 2027', deadlines: [
          { kind: 'abstract_deadline', round: 1, local_time: '2026-11-10 23:59:59', timezone: 'UTC-12', utc_time: '2026-11-11T11:59:59Z', display_time: '2026-11-11 19:59:59' },
          { kind: 'deadline', round: 2, local_time: 'TBD', timezone: 'AoE' },
        ],
        recent_acceptance_rates: [{ year: 2026, submitted: 100, accepted: 20, rate: 0.2, label: '20%', source: 'https://official.example/rates' }],
      }] },
    }, FETCHED, SOURCE, 'Asia/Shanghai');
    expect(editions).toHaveLength(1);
    expect(editions[0].ccfRank).toBe('A');
    expect(editions[0].deadlines).toHaveLength(2);
    expect(editions[0].deadlines[1].utcTime).toBeNull();
    expect(editions[0].acceptanceRates[0].source.sourceUrl).toBe('https://official.example/rates');
    expect(editions[0].sources[0].sourceType).toBe('community');
  });
});
