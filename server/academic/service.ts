import path from 'node:path';
import type { ConferenceSearchQuery } from '../../shared/academicContracts';
import { CcfddlProvider } from './ccfddlProvider';

export class AcademicDataService {
  readonly ccfddl: CcfddlProvider;
  constructor(dataDir: string) {
    this.ccfddl = new CcfddlProvider(path.join(dataDir, 'academic', 'cache', 'ccfddl-conferences-v1.json'));
  }
  searchConferences(query: ConferenceSearchQuery = {}, options?: { refresh?: boolean; signal?: AbortSignal }) {
    return this.ccfddl.search(query, options);
  }
  getConference(id: string, timezone?: string, signal?: AbortSignal) {
    return this.ccfddl.getConference(id, timezone, signal);
  }
  getFilterOptions(signal?: AbortSignal) { return this.ccfddl.getFilterOptions(signal); }
  getUpcoming(days: number, timezone?: string, signal?: AbortSignal) { return this.ccfddl.upcoming(days, timezone, signal); }
  status() { return this.ccfddl.status(); }
}
