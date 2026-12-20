import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, Database, Download, FolderKanban, Landmark, RotateCcw, Target } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess, toastWarning } from '@/store/useToastStore';
import type { Submission, Venue } from '@/types';
import { buildSubmissionIcs } from './ics';
import { useI18n } from '@/i18n';
import { navigateTo } from '@/lib/navigation';
import { Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { getAcademicConference, searchAcademicConferences, type ConferenceDetailResult, type ConferenceEdition } from '@/services/academic';

function ProjectCalendar({ locale, projectId }: { locale: 'zh' | 'en'; projectId: string }) {
  const isZh = locale === 'zh';
  const submissions = useProjectStore((state) => state.submissions);
  const venues = useProjectStore((state) => state.venues);
  const venueMap = new Map(venues.map((item) => [item.id, item]));
  const events = submissions.filter((item) => item.projectId === projectId).map((item) => ({ submission: item, venue: venueMap.get(item.venueId) })).filter((item) => item.venue?.submissionDeadline).sort((a, b) => String(a.venue?.submissionDeadline).localeCompare(String(b.venue?.submissionDeadline)));
  return <section className="mt-3 rounded-xl border border-line bg-surface p-4" data-testid="project-venue-calendar"><div className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-accent" aria-hidden="true" /><div><h2 className="text-sm font-semibold text-ink">{isZh ? '当前项目日历' : 'Project calendar'}</h2><p className="mt-1 text-xs text-muted">{isZh ? '仅显示当前项目已保存且来源提供日期的会议目标。' : 'Only saved project targets with source-provided dates are shown.'}</p></div></div>{events.length === 0 ? <p className="mt-3 rounded-lg border border-dashed border-line-strong px-3 py-5 text-center text-xs text-muted">{isZh ? '暂无可显示的会议日期；未知日期不会被估算。' : 'No displayable conference dates; unknown dates are not estimated.'}</p> : <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">{events.map(({ submission, venue }) => <article key={submission.id} className="rounded-lg border border-line bg-canvas p-3"><div className="flex items-center justify-between gap-2"><strong className="text-sm text-ink">{venue?.shortName || submission.venueShort}</strong><Badge variant="accent" size="xs">{venue?.submissionDeadline}</Badge></div><p className="mt-1 text-[11px] text-muted">{venue?.timezone || (isZh ? '时区未知' : 'Timezone unknown')} · {venue?.source || 'CCFDDL'}</p></article>)}</div>}</section>;
}

function ProjectTargets({ locale, projectId }: { locale: 'zh' | 'en'; projectId: string }) {
  const isZh = locale === 'zh';
  const submissions = useProjectStore((state) => state.submissions);
  const venues = useProjectStore((state) => state.venues);
  const deleteSubmission = useProjectStore((state) => state.deleteSubmission);
  const projectTargets = submissions.filter((item) => item.projectId === projectId);
  const venueMap = new Map(venues.map((item) => [item.id, item]));
  return (
    <section className="mt-3 rounded-xl border border-line bg-surface p-4" data-testid="project-venue-targets">
      <div className="flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold text-ink">{isZh ? '当前项目会议目标' : 'Project conference targets'}</h2><p className="mt-1 text-xs text-muted">{isZh ? '只显示已保存到当前项目的真实来源记录。' : 'Only records saved to this project are shown.'}</p></div><Badge variant="outline">{projectTargets.length}</Badge></div>
      {projectTargets.length === 0 ? <p className="mt-3 rounded-lg border border-dashed border-line-strong px-3 py-5 text-center text-xs text-muted">{isZh ? '尚未加入会议目标。' : 'No conference targets yet.'}</p> : <div className="mt-3 space-y-2">{projectTargets.map((target) => { const venue = venueMap.get(target.venueId); const deadline = venue?.submissionDeadline; return <article key={target.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3 py-2.5"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><strong className="text-sm text-ink">{target.venueName}</strong><Badge variant="neutral" size="xs">{target.status}</Badge></div><p className="mt-1 text-xs text-muted">{deadline ? `${isZh ? '截止：' : 'Deadline: '}${deadline}` : (isZh ? '截止日期：来源未提供' : 'Deadline: unavailable from source')}</p><p className="mt-1 text-[10px] text-faint">{venue?.source || 'CCFDDL'} · {target.notes || (isZh ? '无备注' : 'No notes')}</p></div><Button size="xs" variant="ghost" onClick={() => deleteSubmission(target.id)}>{isZh ? '移除' : 'Remove'}</Button></article>; })}</div>}
    </section>
  );
}

function AcademicConferenceExplorer({ locale, projectId, projectName }: { locale: 'zh' | 'en'; projectId: string; projectName: string }) {
  const isZh = locale === 'zh';
  const [search, setSearch] = useState('');
  const [rank, setRank] = useState<'A' | 'B' | 'C' | 'all'>('all');
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<ConferenceEdition[]>([]);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const forceRefreshRef = useRef(false);
  const [detail, setDetail] = useState<ConferenceDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState<string | null>(null);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const submissions = useProjectStore((state) => state.submissions);
  const addSubmission = useProjectStore((state) => state.addSubmission);
  const addVenue = useProjectStore((state) => state.addVenue);
  const projectSubmissions = submissions.filter((item) => item.projectId === projectId);
  const venues = useProjectStore((state) => state.venues);
  const targetIds = new Set(projectSubmissions.map((item) => item.venueId));
  const exportIcs = () => {
    const content = buildSubmissionIcs(projectName, projectSubmissions, venues);
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `eastex-${projectId}-deadlines.ics`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toastSuccess(isZh ? '日历文件已导出' : 'Calendar file exported', isZh ? '请在日历应用中导入 ICS 文件' : 'Import the ICS file into your calendar application');
  };

  const addEditionToProject = (edition: ConferenceEdition) => {
    if (targetIds.has(edition.id)) {
      toastWarning(isZh ? '该会议已经加入当前项目' : 'This conference is already in the project');
      return;
    }
    const now = new Date().toISOString();
    const venue: Venue = {
      id: edition.id,
      kind: 'conference',
      name: edition.title,
      shortName: edition.title,
      year: edition.year ?? undefined,
      fields: edition.category ? [edition.category] : [],
      ccf: edition.ccfRank === 'A' || edition.ccfRank === 'B' || edition.ccfRank === 'C' ? edition.ccfRank : 'N/A',
      website: edition.website ?? '',
      description: edition.description,
      location: edition.place ?? undefined,
      source: edition.sources[0]?.sourceUrl ?? 'CCFDDL',
      lastUpdated: edition.fetchedAt,
      isMock: false,
      timezone: edition.deadlines.find((item) => item.timezone)?.timezone ?? timezone,
      submissionDeadline: edition.deadlines.find((item) => item.kind === 'deadline')?.displayTime ?? undefined,
    };
    addVenue(venue);
    const submission: Submission = {
      id: `ccfddl-${edition.id}-${projectId}`,
      projectId,
      venueId: venue.id,
      venueName: venue.name,
      venueShort: venue.shortName,
      venueKind: 'conference',
      paperTitle: '',
      status: 'draft',
      isMock: false,
      notes: `来源：CCFDDL；届次：${edition.year ?? '未知'}；抓取时间：${edition.fetchedAt}`,
      history: [],
    };
    addSubmission(submission);
    toastSuccess(isZh ? '已加入当前项目' : 'Added to current project', edition.title);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    const refreshRequest = forceRefreshRef.current;
    void searchAcademicConferences({ query: search.trim() || undefined, ccfRank: rank === 'all' ? undefined : rank, offset, limit: 50, displayTimezone: timezone }, { refresh: refreshRequest })
      .then((page) => {
        if (!active) return;
        setItems((current) => offset ? Array.from(new Map([...current, ...page.items].map((item) => [item.id, item])).values()) : page.items);
        setTotal(page.total);
        setNextOffset(page.nextOffset);
        setStale(page.stale);
        setFetchedAt(page.fetchedAt);
        if (refreshRequest) forceRefreshRef.current = false;
        setError(null);
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (active) setLoading(false); if (refreshRequest) forceRefreshRef.current = false; });
    return () => { active = false; };
  }, [search, rank, offset, refreshKey, timezone]);

  const resetSearch = (value: string) => { setSearch(value); setOffset(0); setItems([]); setNextOffset(null); };
  const refresh = () => { forceRefreshRef.current = true; setOffset(0); setItems([]); setNextOffset(null); setRefreshKey((value) => value + 1); };
  const loadMore = () => { if (!loading && nextOffset !== null) setOffset(nextOffset); };
  const loadConferenceDetail = async (conferenceKey: string) => {
    setDetailLoading(conferenceKey);
    try { setDetail(await getAcademicConference(conferenceKey, timezone)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setDetailLoading(null); }
  };
  const openDetail = (edition: ConferenceEdition) => void loadConferenceDetail(edition.seriesKey);

  return (
    <section className="rounded-xl border border-accent-line/50 bg-surface p-4" data-testid="academic-conference-explorer">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink">{isZh ? 'CCFDDL 社区会议目录' : 'CCFDDL community conference directory'}</h2>
          <p className="mt-1 text-xs text-muted">{isZh ? 'CCFDDL 社区维护的会议数据；投稿信息请以会议官网为准。' : 'Community-maintained CCFDDL conference data. Verify submission details on the conference website.'}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={stale ? 'warn' : 'outline'}>{stale ? (isZh ? '缓存数据' : 'Cached data') : (isZh ? '社区来源' : 'Community source')}</Badge>
          <Button size="sm" variant="secondary" icon={RotateCcw} onClick={refresh} disabled={loading}>{isZh ? '刷新' : 'Refresh'}</Button><Button size="sm" variant="secondary" icon={Download} onClick={exportIcs} disabled={projectSubmissions.length === 0}>{isZh ? '导出 ICS' : 'Export ICS'}</Button>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <input aria-label={isZh ? '搜索会议' : 'Search conferences'} value={search} onChange={(event) => resetSearch(event.target.value)} placeholder={isZh ? '搜索会议名称或主题' : 'Search name or topic'} className="h-9 min-w-[220px] flex-1 rounded-md border border-line bg-canvas px-3 text-sm text-ink outline-none focus:border-accent" />
        <select aria-label={isZh ? 'CCF 等级' : 'CCF rank'} value={rank} onChange={(event) => { setRank(event.target.value as 'A' | 'B' | 'C' | 'all'); setOffset(0); setItems([]); }} className="h-9 rounded-md border border-line bg-canvas px-3 text-sm text-ink">
          <option value="all">{isZh ? '全部等级' : 'All ranks'}</option><option value="A">CCF A</option><option value="B">CCF B</option><option value="C">CCF C</option>
        </select>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-faint">
        <span>{total} {isZh ? '条结果' : 'results'}{fetchedAt ? ` · ${isZh ? '抓取于' : 'Fetched'} ${formatDate(fetchedAt, locale)}` : ''} · {timezone}</span>
        <span>{isZh ? '匹配度不是录用概率' : 'Match is not an acceptance probability'}</span>
      </div>
      {error ? <p role="alert" className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p> : null}
      {items.length ? <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
        {items.map((edition) => <article key={edition.id} className="rounded-lg border border-line bg-canvas p-3">
          <div className="flex items-start justify-between gap-2"><div><h3 className="text-sm font-semibold text-ink">{edition.title}{edition.year ? ` ${edition.year}` : ''}</h3><p className="mt-1 text-xs text-muted">{edition.category || (isZh ? '类别未提供' : 'Category unavailable')} · {edition.ccfRank ? `CCF ${edition.ccfRank}` : (isZh ? 'CCF 等级未知' : 'CCF rank unknown')}</p></div><Badge variant="outline">{isZh ? '社区数据' : 'Community'}</Badge></div>
          <p className="mt-2 line-clamp-2 text-xs text-muted">{edition.description || (isZh ? '暂无简介' : 'No description available')}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            {edition.website ? <a className="text-accent hover:underline" href={edition.website} target="_blank" rel="noreferrer">{isZh ? '会议官网' : 'Official site'}</a> : null}
            <button type="button" className="font-medium text-accent hover:underline" onClick={() => void openDetail(edition)}>{detailLoading === edition.seriesKey ? (isZh ? '加载中…' : 'Loading…') : (isZh ? '查看届次与截止日期' : 'Editions and deadlines')}</button><button type="button" className="font-medium text-accent hover:underline" onClick={() => addEditionToProject(edition)}>{isZh ? '加入当前项目' : 'Add to project'}</button>
          </div>
        </article>)}
      </div> : !loading && !error ? <p className="mt-4 rounded-lg bg-canvas px-3 py-5 text-center text-xs text-muted">{isZh ? '没有匹配的会议。' : 'No matching conferences.'}</p> : null}
      {loading ? <p aria-live="polite" className="mt-3 text-xs text-muted">{isZh ? '正在查询 CCFDDL…' : 'Querying CCFDDL…'}</p> : null}
      {nextOffset !== null ? <div className="mt-3 text-center"><Button variant="secondary" size="sm" onClick={loadMore} disabled={loading}>{isZh ? '加载更多' : 'Load more'}</Button></div> : null}
      {detail ? <div role="dialog" aria-modal="true" aria-label={isZh ? '会议届次详情' : 'Conference edition details'} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setDetail(null)}><div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-line bg-surface p-5 shadow-xl" onClick={(event) => event.stopPropagation()}><div className="flex items-start justify-between gap-3"><div><h3 className="text-base font-semibold text-ink">{String(detail.conference.title ?? detail.conference.conference ?? '')}</h3><p className="mt-1 text-xs text-muted">{isZh ? '来源：CCFDDL 社区数据；请核验官网' : 'Source: CCFDDL community data; verify on the official site'} · {detail.stale ? (isZh ? '缓存' : 'Cached') : (isZh ? '最新抓取' : 'Fresh')}</p></div><Button variant="ghost" size="sm" onClick={() => setDetail(null)}>{isZh ? '关闭' : 'Close'}</Button></div>{detail.ambiguous && Array.isArray(detail.matches) ? <div className="mt-3 rounded-md border border-warn/30 bg-warn-soft p-3"><p className="text-xs font-semibold text-warn">{isZh ? '发现同名或相近会议，请选择准确条目' : 'Multiple similar conferences found. Choose the correct one.'}</p><div className="mt-2 flex flex-wrap gap-2">{detail.matches.map((match, index) => <button key={index} type="button" className="rounded border border-warn/30 px-2 py-1 text-xs text-ink" onClick={() => { const key = typeof match === 'object' && match !== null ? String((match as Record<string, unknown>).conference_key ?? (match as Record<string, unknown>).key ?? '') : String(match); if (key) void loadConferenceDetail(key); }}>{typeof match === 'string' ? match : JSON.stringify(match)}</button>)}</div><p className="mt-2 text-[11px] text-muted">{isZh ? '候选项仅展示；需选择匹配 conference_key 的候选以重新查询详情。' : 'Candidates are listed for disambiguation; select a matching conference_key to reload details.'}</p></div> : null}<div className="mt-4 space-y-3">{(detail.editions ?? []).map((edition) => <article key={edition.id} className="rounded-lg border border-line bg-canvas p-3"><h4 className="text-sm font-semibold text-ink">{String(edition.year ?? '')}</h4><dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">{Object.entries(edition).filter(([key, value]) => !['id', 'year', 'edition'].includes(key) && value !== null && value !== undefined && value !== '').map(([key, value]) => <div key={key}><dt className="text-faint">{key}</dt><dd className="break-words text-ink-2">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd></div>)}</dl></article>)}</div></div></div> : null}
    </section>
  );
}

export default function VenueWorkspace() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const projects = useProjectStore((s) => s.projects);
  const project = projects.find((item) => item.id === activeProjectId) ?? projects[0];

  if (!project) {
    return (
      <div data-testid="venue-workspace" className="flex h-full min-h-0 flex-col overflow-y-auto bg-canvas">
        <div className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-5 sm:px-6">
          <PageHeader eyebrow={t('venue.eyebrow')} icon={Landmark} title={t('venue.title')} description={t('venue.subtitle')} />
          <div className="mt-5" data-testid="venue-no-project">
            <EmptyState icon={Target} title={t('venue.noProject.title')} description={t('venue.noProject.desc')} action={<Button variant="primary" size="sm" icon={ArrowLeft} onClick={() => navigateTo('dashboard')}>{t('venue.noProject.cta')}</Button>} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="venue-workspace" className="flex h-full min-h-0 flex-col overflow-y-auto bg-canvas">
      <div className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-5 sm:px-6">
        <PageHeader eyebrow={t('venue.eyebrow')} icon={Landmark} title={t('venue.title')} description={t('venue.subtitle')} meta={<><Badge variant="outline" className="gap-1.5"><FolderKanban className="h-3 w-3 text-accent" aria-hidden="true" />{t('venue.project.label')}: {project.name}</Badge><Badge variant="outline" className="gap-1.5"><Database className="h-3 w-3" aria-hidden="true" />{locale === 'zh' ? 'CCFDDL 社区数据' : 'CCFDDL community data'}</Badge></>} />
        <div className="pt-3.5"><ProjectCalendar locale={locale} projectId={project.id} /><ProjectTargets locale={locale} projectId={project.id} /><AcademicConferenceExplorer locale={locale} projectId={project.id} projectName={project.name} /></div>
        <footer className="mt-5 flex items-start gap-1.5 border-t border-line pt-3 text-[10.5px] leading-relaxed text-faint"><Database className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" /><span>{t('venue.footer.note')}</span></footer>
      </div>
    </div>
  );
}
