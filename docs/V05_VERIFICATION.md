# EasyTex V0.5 Academic Intelligence — Verification

## Implemented and checked

| Check | Result | Evidence / boundary |
| --- | --- | --- |
| TypeScript + production build | Pass | `npm run build` completed after the Venue explorer and detail contract changes. The existing Vite warning about `aiClient.ts` being both dynamically and statically imported remains unrelated. |
| CCFDDL direct MCP smoke test | Pass | Node HTTP calls to `https://ccfddl.com/mcp` returned successful `search_conferences` and `get_conference` results for CVPR. The local provider returned one `cvpr27` summary with CCF A and a sourced 2026 acceptance statistic; detail returned the 2027 edition, four deadline events with UTC instants, and official site link. |
| Authenticated local API integration | Pass | Isolated service returned HTTP 200 for search and detail; query `CVPR` yielded one result with `year: null` (as absent in summary), and details normalized seven editions with four deadline events for the latest edition. |
| Legacy Venue E2E suite | Pass for legacy Venue coverage | Isolated Playwright E2E passed “Venue search, CCF filter, detail, calendar and targets” and reported no console errors during the module suite. This covers the old demo flow, not the newly added live explorer. |
| Full existing E2E run | Incomplete | The run passed shell, V0.2 and V0.3 suites, then reached V0.4 suite 1/7 and was terminated at the 10-minute command limit. It is not reported as a full pass. |
| Vitest suite | Blocked before test execution | `npm run test -- --run` discovered 34 suites, but each failed during collection with `TypeError: Cannot read properties of undefined (reading 'config')` at its first Vitest suite declaration. New provider tests were affected by the same runner initialization problem; no assertions ran. |
| V0.5-specific browser E2E | Not yet implemented | Existing E2E asserts only the legacy mock Venue workflow. |
| CCFDDL redistribution license | Unverified | Runtime MCP integration is used; no catalogue is bundled. |

## Automated tests added

`server/academic/ccfddlProvider.test.ts` covers deadline time semantics, unknown/TBD values, timezone day keys, detail provenance, and mocked MCP pagination. These tests need rerunning once the Vitest runner issue is resolved.

## Still outside this increment

The CCFDDL explorer is read-only. It does not yet create project submission targets from live records, populate the existing calendar with live events, or export ICS. Journal sources, Crossref/OpenAlex DOI enrichment, AI Copilot tools, deterministic recommendations, project task planning, template compliance, and a V0.5 browser E2E remain unimplemented.
