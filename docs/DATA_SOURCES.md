# Academic data sources and usage boundaries

| Source | Use in this increment | Source type and attribution | License / authorization status |
| --- | --- | --- | --- |
| CCFDDL MCP (`https://ccfddl.com/mcp`) | Live conference search, conference detail, deadline and reported historical acceptance data | Community-maintained; each response records the dataset URL, retrieval time, provider version, raw value, and verification status | Provider/data redistribution terms have not been independently confirmed. EasyTex queries the MCP at runtime and does not bundle or redistribute its catalogue. |
| Official conference websites | Outbound verification links supplied by CCFDDL for conference editions | Publisher/organizer primary source when present | No website content is copied into the local catalogue. Users should confirm consequential details at the official site. |
| CCF directory | No dataset imported | Official classification source | The seventh edition's publication/update was checked during development, but direct redistribution permission was not established; the directory is not bundled. |
| Acceptance statistics referenced by CCFDDL | Displayed as historical observations with source URL and raw counts when available | Community record; verification remains partial | No inference is made about an individual submission's acceptance probability. Verify the cited report before relying on the figures. |
| Crossref / OpenAlex | Not implemented in this increment | N/A | No live DOI metadata calls or bundled datasets are claimed. |
| Journal metrics (JCR, CAS zones, impact factor) | Not implemented as live data | N/A | No restricted metric dataset is copied or presented as verified. |

## Provenance rules

Unknown fields remain `null`. The app stores source identifiers, URLs, retrieval timestamps, version labels, verification states, provenance notes, and raw source values where available. Community data is not described as official data. Cached responses are marked stale when the provider is unavailable or marks its own result stale.
