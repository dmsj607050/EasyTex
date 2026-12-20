# EasyTex V0.5 — Academic Intelligence

## Scope

V0.5 begins replacing the Venue Center's simulated conference catalogue with a separately identified, traceable CCFDDL community-data path. This increment does not replace the mock venue store used by existing calendars, recommendations, or submission drafts.

## Implemented in this increment

- `shared/academicContracts.ts` defines source records, verification states, conference editions, deadline events, acceptance statistics, search pages, detail results, and provider status.
- `server/academic/ccfddlProvider.ts` calls the CCFDDL Streamable HTTP MCP endpoint, parses SSE JSON-RPC responses, normalizes conference summaries and details, retains raw values and source URLs, and caches the fetched catalogue locally with a 15-minute TTL and atomic replacement.
- Catalogue retrieval follows `next_offset` with a 100-page safety ceiling, stops on invalid/non-advancing offsets or empty pages, and records declared versus normalized counts in provenance. Client pagination and catalogue retrieval are separate operations.
- On provider errors, the last valid snapshot remains available and is marked stale. A successful fetch that is already stale at the source retains that state.
- `server/academic/deadlineService.ts` preserves original local time, source timezone, UTC instant, display timezone, and source value. TBD and unknown events are not converted into guessed instants.
- Local API endpoints expose provider status, conference search, conference detail, filter options, and upcoming deadlines behind the existing local-service authentication.
- Venue Center's conference tab includes a separate CCFDDL community explorer for keyword search, CCF A/B/C filtering, paging, refresh, edition details, deadline provenance, and historical acceptance-statistic sources. Existing mock venue cards remain visibly marked as demo data and are not silently converted into live records.
- Local API integration and direct provider calls were smoke-tested against the live MCP; search and detail return separate normalized summary and edition records.

## Data interpretation

- CCFDDL is a community-maintained source. Its conference ranks and deadlines are labeled as community data and should be checked against the official conference site before acting.
- Missing years and values remain `null`; conference summaries without a year do not inherit an inferred year from the edition identifier.
- Historical acceptance statistics describe reported past submissions and acceptances. They are not an estimate of an individual paper's acceptance probability.
- Deadline instants are only shown when the source provides a valid UTC instant and source timezone. A date-only value remains date-only; TBD remains unknown.
- The CCF directory has not been copied into EasyTex. Its use terms and redistribution authorization have not been established in this implementation.

## Current boundary

The CCFDDL explorer is read-only. It does not yet add a live conference as a project submission target, populate the existing calendar with live events, or produce ICS files. Journals, Crossref/OpenAlex DOI enrichment, AI Research Copilot tools, deterministic target recommendations, task planning, and template-compliance workflows remain unimplemented. The current E2E harness still tests the legacy mock Venue workflow and does not yet assert the live explorer.
