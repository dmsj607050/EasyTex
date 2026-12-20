import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';

/**
 * EasyTex V0.3 — Visual LaTeX Engine E2E suites.
 *
 * Runs inside the isolated temporary stack started by scripts/e2e.mjs (after the V0.2
 * suites) or alone via E2E_V03_ONLY=1. Every fixture project is imported from
 * tests/fixtures/latex/visual through the real ZIP import dialog, compiled with real
 * TeX Live (pdfLaTeX), and exercised through the real UI (layout mode, inspector,
 * drag/drop, trial candidate, validation, diff, apply, undo/redo, conflict, SourceTableEditor).
 */

const VISUAL_FIXTURES = path.resolve('tests/fixtures/latex/visual');
const LATEX_ASSETS = path.resolve('tests/fixtures/latex/assets');

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertIncludes(text, needle, label) {
  const hay = String(text ?? '');
  if (!hay.includes(needle)) {
    throw new Error((label || 'text') + ' missing "' + needle + '" (got: ' + hay.slice(0, 220).replace(/\n/g, ' | ') + ')');
  }
}

function assertNotIncludes(text, needle, label) {
  const hay = String(text ?? '');
  if (hay.includes(needle)) throw new Error((label || 'text') + ' unexpectedly contains "' + needle + '"');
}

function assertNoForcedBreaks(source, label) {
  const forced = /\\begin\{(?:figure|table)\*?\}\s*\[[^\]]*H[^\]]*\]/.exec(source) || /\\(?:clearpage|newpage|pagebreak)\b/.exec(source);
  if (forced) throw new Error((label || 'source') + ' introduced forbidden layout command: ' + forced[0]);
}

/* ------------------------------ fixture ZIPs ------------------------------ */

function buildFixtureZip(fixture, outPath) {
  const root = path.join(VISUAL_FIXTURES, fixture);
  const entries = {};
  const addDir = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) addDir(abs, rel);
      else entries[rel] = new Uint8Array(fs.readFileSync(abs));
    }
  };
  addDir(root, '');
  const mainBytes = entries['main.tex'] || new Uint8Array();
  const mainText = new TextDecoder().decode(mainBytes);
  if (mainText.includes('figures/figure.png')) {
    entries['figures/figure.png'] = new Uint8Array(fs.readFileSync(path.join(LATEX_ASSETS, 'figure.png')));
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(zipSync(entries, { level: 6 })));
  return outPath;
}

/* ------------------------------ DOM helpers ------------------------------ */

async function gotoEditor(page) {
  await page.getByTestId('activity-editor').click();
  await page.getByTestId('editor-workspace').waitFor({ timeout: 15000 });
  await page.locator('.monaco-editor').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
}

async function compileForLayout(page, opts = {}) {
  const timeout = opts.timeout || 180000;
  await page.getByTestId('compile-button').click();
  if (opts.trust) {
    await page.getByTestId('trust-compile-modal').waitFor({ timeout: 8000 });
    await page.getByTestId('trust-compile-confirm').click();
  }
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="status-compile"]');
    return el && ['success', 'warning', 'error'].includes(el.getAttribute('data-status') || '');
  }, null, { timeout });
  const status = await page.getByTestId('status-compile').getAttribute('data-status');
  if (status !== 'success' && status !== 'warning') {
    const logText = await page.getByTestId('compile-log-content').innerText().catch(() => '');
    throw new Error('compile failed (' + status + '): ' + logText.slice(0, 500).replace(/\n/g, ' | '));
  }
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="editor-layout-edit"]');
    return b && !b.disabled;
  }, null, { timeout });
  await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="real-pdf-viewer"]')?.getAttribute('data-state') === 'ready', null, { timeout: 30000 }).catch(() => undefined);
  await page.waitForTimeout(800);
  return { status, trusted: Boolean(opts.trust) };
}

async function enterLayout(page) {
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="editor-layout-edit"]');
    return b && !b.disabled;
  }, null, { timeout: 30000 });
  await page.getByTestId('editor-layout-edit').click();
  await page.getByTestId('layout-inspector').waitFor({ timeout: 15000 });
  await page.getByTestId('layout-object-list').waitFor({ timeout: 15000 });
  await page.waitForTimeout(900);
}

async function layoutObjects(page) {
  return page.evaluate(() => ({
    items: [...document.querySelectorAll('[data-testid^="layout-object-item-"]')].map((el) => ({
      id: el.getAttribute('data-object-id'),
      mapped: el.getAttribute('data-mapped'),
      text: el.innerText.replace(/\n/g, ' | ').slice(0, 120),
    })),
    pdf: [...document.querySelectorAll('[data-testid="pdf-object"]')].map((el) => ({
      id: el.getAttribute('data-object-id'),
      page: el.getAttribute('data-page-number'),
      selected: el.getAttribute('data-selected'),
      ambiguous: el.getAttribute('data-ambiguous'),
      low: el.getAttribute('data-low'),
      confidence: el.getAttribute('data-confidence'),
    })),
  }));
}

async function selectLayoutObject(page, objectId) {
  await page.locator('[data-testid="layout-object-list"] [data-object-id="' + objectId + '"]').click();
  await page.waitForFunction(() => !!document.querySelector('[data-testid="layout-selected-name"]'), null, { timeout: 10000 });
  await page.waitForTimeout(850);
}

async function readEditorState(page) {
  return page.evaluate(() => ({
    pendingBar: !!document.querySelector('[data-testid="layout-pending-bar"]'),
    pendingText: document.querySelector('[data-testid="layout-pending-bar"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 200) || null,
    inspector: !!document.querySelector('[data-testid="layout-inspector"]'),
    selectedName: document.querySelector('[data-testid="layout-selected-name"]')?.innerText || null,
    width: document.querySelector('[data-testid="layout-width-input"]')?.value ?? null,
    caption: document.querySelector('[data-testid="layout-caption-input"]')?.value ?? null,
    candidateBadge: !!document.querySelector('[data-testid="pdf-candidate-badge"]'),
    realBadge: !!document.querySelector('[data-testid="pdf-real-badge"]'),
    pdfKind: document.querySelector('[data-testid="pdf-preview"]')?.getAttribute('data-pdf-kind') || null,
    layoutPressed: document.querySelector('[data-testid="editor-layout-edit"]')?.getAttribute('aria-pressed') || null,
    layoutDisabled: document.querySelector('[data-testid="editor-layout-edit"]')?.disabled ?? null,
    layoutLabel: document.querySelector('[data-testid="editor-layout-edit"]')?.innerText?.trim() || null,
    mapBanner: document.querySelector('[data-testid="layout-map-status"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 180) || null,
    staleBanner: document.querySelector('[data-testid="pdf-stale-banner"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 180) || null,
    geometry: document.querySelector('[data-testid="layout-actual-geometry"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 240) || null,
    highlightCount: document.querySelectorAll('.ed-layout-range').length,
    selectedPdf: [...document.querySelectorAll('[data-testid="pdf-object"][data-selected="true"]')].map((el) => el.getAttribute('data-object-id')),
    pdfPages: document.querySelectorAll('.rp-page').length,
    toasts: [...document.querySelectorAll('[data-testid="toast"]')].map((el) => el.innerText.replace(/\n+/g, ' | ').slice(0, 140)),
    compilePanel: !!document.querySelector('[data-testid="compile-log-panel"]'),
    tableEditor: !!document.querySelector('[data-testid="source-table-editor"]'),
    activeTab: document.querySelector('.ed-tab.is-active')?.getAttribute('data-testid') || null,
  }));
}

async function waitForTrialOutcome(page, timeout = 180000) {
  await page.waitForSelector('[data-testid="layout-validation"], [data-testid="layout-trial-error"]', { timeout });
  await page.waitForTimeout(700);
  const info = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="layout-trial-panel"]');
    return {
      phase: panel?.getAttribute('data-phase') || null,
      validationStatus: panel?.getAttribute('data-validation-status') || document.querySelector('[data-testid="layout-validation"]')?.getAttribute('data-validation-status') || document.querySelector('[data-testid="layout-validation-status"]')?.getAttribute('data-status') || '',
      summary: document.querySelector('[data-testid="layout-validation-summary"]')?.innerText || '',
      error: document.querySelector('[data-testid="layout-trial-error"]')?.innerText || '',
      candidateBadge: !!document.querySelector('[data-testid="pdf-candidate-badge"]'),
      pdfKind: document.querySelector('[data-testid="pdf-preview"]')?.getAttribute('data-pdf-kind') || null,
      candidateId: (document.querySelector('[data-testid="layout-candidate-id"]')?.innerText || '').trim(),
      applyDisabled: document.querySelector('[data-testid="layout-apply"]')?.disabled ?? null,
      applyNote: document.querySelector('[data-testid="layout-apply-note"]')?.innerText || '',
      checks: [...document.querySelectorAll('[data-testid^="layout-validation-check-"]')].map((el) => ({ id: el.getAttribute('data-testid'), status: el.getAttribute('data-status') || '' })),
      newErrors: document.querySelector('[data-testid="layout-validation-new-errors"]')?.getAttribute('data-count') ?? null,
      moved: document.querySelector('[data-testid="layout-validation-moved"]')?.innerText || '',
      template: document.querySelector('[data-testid="layout-validation-template"]')?.innerText || '',
      pageDelta: document.querySelector('[data-testid="layout-validation-page-delta"]')?.innerText || '',
    };
  });
  if (info.error) throw new Error('trial compile failed: ' + String(info.error).slice(0, 320));
  return info;
}

async function runLayoutTrial(page, opts = {}) {
  await page.getByTestId('layout-trial').click();
  await page.getByTestId('layout-trial-panel').waitFor({ timeout: 15000 });
  return waitForTrialOutcome(page, opts.timeout || 180000);
}

async function waitForApplySettled(page, timeout = 60000) {
  await page.waitForFunction(() => {
    if (document.querySelector('[data-testid="layout-pending-bar"]')) return true;
    const badge = document.querySelector('[data-testid="pdf-candidate-badge"]');
    const viewer = document.querySelector('[data-testid="real-pdf-viewer"]');
    const edit = document.querySelector('[data-testid="editor-layout-edit"]');
    const refreshing = document.querySelector('[data-testid="real-pdf-refreshing"]');
    return !badge && !refreshing && viewer && viewer.getAttribute('data-state') === 'ready' && (!edit || !edit.disabled);
  }, null, { timeout }).catch(() => undefined);
  await page.waitForTimeout(1400);
}

async function clickApplyAndConfirm(page, buttonTestId = 'layout-apply') {
  await page.getByTestId(buttonTestId).click();
  await page.waitForTimeout(400);
  if (await page.locator('[data-testid="layout-apply-confirm"]').count()) {
    await page.getByTestId('layout-apply-confirm').click();
  }
}

async function recompilePendingIfNeeded(page, timeout = 180000) {
  if (!(await page.locator('[data-testid="layout-pending-bar"]').count())) return false;
  const btn = page.locator('[data-testid="layout-pending-bar"] [data-testid="layout-recompile"]');
  if (!(await btn.count())) return false;
  await btn.click();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="status-compile"]');
    return el && ['success', 'warning'].includes(el.getAttribute('data-status') || '');
  }, null, { timeout });
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid="editor-layout-edit"]');
    return b && !b.disabled;
  }, null, { timeout }).catch(() => undefined);
  await page.waitForFunction(() => document.querySelector('[data-testid="real-pdf-viewer"]')?.getAttribute('data-state') === 'ready', null, { timeout: 30000 }).catch(() => undefined);
  await page.waitForTimeout(1400);
  return true;
}

async function applyLayoutTrial(page, opts = {}) {
  await clickApplyAndConfirm(page, 'layout-apply');
  await page.waitForFunction(() => !document.querySelector('[data-testid="layout-trial-panel"]'), null, { timeout: opts.timeout || 90000 });
  await waitForApplySettled(page, opts.settleTimeout || 60000);
  return readEditorState(page);
}

async function applySourceTable(page, opts = {}) {
  await clickApplyAndConfirm(page, 'source-table-apply');
  await page.waitForFunction(() => !document.querySelector('[data-testid="layout-trial-panel"]') && !document.querySelector('[data-testid="source-table-editor"]'), null, { timeout: opts.timeout || 90000 });
  await waitForApplySettled(page, opts.settleTimeout || 60000);
  const recompiled = await recompilePendingIfNeeded(page);
  return { recompiled, state: await readEditorState(page) };
}

async function waitForPdfText(page, needle, timeout = 30000) {
  try {
    await page.waitForFunction((text) => (document.querySelector('[data-testid="real-pdf-viewer"]')?.innerText || '').includes(text), needle, { timeout });
    return true;
  } catch {
    return (await page.locator('[data-testid="real-pdf-viewer"]').innerText().catch(() => '')).includes(needle);
  }
}

async function dragObjectToVisibleZone(page, objectId, preferredKeys) {
  const loc = page.locator('[data-testid="pdf-object"][data-object-id="' + objectId + '"]');
  await loc.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(850);
  const box = await loc.boundingBox();
  if (!box) throw new Error('no pdf-object overlay for ' + objectId);
  const sx = box.x + box.width / 2;
  const sy = box.y + Math.min(box.height / 2, 24);
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 14, sy + 14, { steps: 6 });
  await page.waitForTimeout(500);
  const zones = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="pdf-drop-zone-"]')].map((el) => {
    const r = el.getBoundingClientRect();
    return {
      id: el.getAttribute('data-testid'),
      key: el.getAttribute('data-zone-key'),
      blocked: el.getAttribute('data-blocked'),
      page: el.closest('[data-testid^="pdf-page-"]')?.getAttribute('data-testid') || '',
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.width),
      h: Math.round(r.height),
      inView: r.top >= 62 && r.bottom <= window.innerHeight - 12,
    };
  }));
  let picked = null;
  for (const key of preferredKeys) {
    const list = zones.filter((z) => z.key === key && z.inView && z.w > 20 && z.h > 8);
    if (list.length) { picked = list[0]; break; }
  }
  if (!picked) {
    for (const key of preferredKeys) {
      const list = zones.filter((z) => z.key === key && z.y > 60 && z.y < 880 && z.w > 20 && z.h > 8);
      if (list.length) { picked = list[0]; break; }
    }
  }
  if (!picked) {
    await page.mouse.up().catch(() => undefined);
    throw new Error('no usable drop zone during drag for ' + objectId + '; zones=' + JSON.stringify(zones.slice(0, 12)));
  }
  await page.mouse.move(picked.x + picked.w / 2, picked.y + Math.min(picked.h / 2, 22), { steps: 14 });
  await page.waitForTimeout(550);
  const during = await page.evaluate(() => {
    const g = document.querySelector('[data-testid="pdf-drag-ghost"]');
    return {
      ghost: g ? { key: g.getAttribute('data-zone-key'), kind: g.getAttribute('data-zone-kind'), text: g.innerText.replace(/\n+/g, ' | ').slice(0, 140) } : null,
      blockedBanner: document.querySelector('[data-testid="pdf-layout-blocked"]')?.innerText?.slice(0, 160) || null,
      activeZones: [...document.querySelectorAll('[data-testid^="pdf-drop-zone-"][data-active="true"]')].map((el) => ({ id: el.getAttribute('data-testid'), blocked: el.getAttribute('data-blocked') })),
    };
  });
  await page.mouse.up();
  return { picked, zones, during };
}

async function readTableUi(page) {
  return page.evaluate(() => {
    const cell = (id) => {
      const el = document.querySelector('[data-testid="' + id + '"]');
      if (!el) return null;
      return { value: el.value !== undefined ? el.value : el.innerText, highlight: el.getAttribute('data-highlight'), readonly: el.getAttribute('data-readonly'), kind: el.getAttribute('data-kind'), tag: el.tagName };
    };
    const editor = document.querySelector('[data-testid="source-table-editor"]');
    const summary = document.querySelector('[data-testid="source-table-plan-summary"]');
    const validation = document.querySelector('[data-testid="source-table-validation"]');
    return {
      exists: !!editor,
      editable: editor?.getAttribute('data-editable') || null,
      readonly: editor?.getAttribute('data-readonly') || null,
      planState: editor?.getAttribute('data-plan-state') || null,
      trialState: editor?.getAttribute('data-trial-state') || null,
      applyState: editor?.getAttribute('data-apply-state') || null,
      patches: editor?.getAttribute('data-patches-count') || null,
      editedCells: editor?.getAttribute('data-edited-cells') || null,
      highlightChanges: editor?.getAttribute('data-highlight-changes') || null,
      title: document.querySelector('[data-testid="source-table-title"]')?.innerText || '',
      env: document.querySelector('[data-testid="source-table-env"]')?.innerText || '',
      caption: document.querySelector('[data-testid="source-table-caption"]')?.innerText || '',
      position: document.querySelector('[data-testid="source-table-position"]')?.innerText || '',
      planSummary: summary?.innerText || '',
      planSummaryData: { edited: summary?.getAttribute('data-edited-cells') || null, highlights: summary?.getAttribute('data-highlight-changes') || null, patches: summary?.getAttribute('data-patches') || null },
      grid: {
        editable: document.querySelector('[data-testid="source-table-grid"]')?.getAttribute('data-editable') || null,
        rows: document.querySelector('[data-testid="source-table-grid"]')?.getAttribute('data-rows') || null,
        columns: document.querySelector('[data-testid="source-table-grid"]')?.getAttribute('data-columns') || null,
      },
      cell1_1: cell('source-table-cell-1-1'),
      cell2_1: cell('source-table-cell-2-1'),
      cell4_1: cell('source-table-cell-4-1'),
      cell1_0: cell('source-table-cell-1-0'),
      change11: document.querySelector('[data-testid="source-table-change-1-1"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 160) || null,
      highlightChange11: document.querySelector('[data-testid="source-table-highlight-change-1-1"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 160) || null,
      highlightChange41: document.querySelector('[data-testid="source-table-highlight-change-4-1"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 160) || null,
      trialButton: { disabled: document.querySelector('[data-testid="source-table-trial"]')?.disabled ?? null, text: document.querySelector('[data-testid="source-table-trial"]')?.innerText?.trim() || null },
      applyButton: { disabled: document.querySelector('[data-testid="source-table-apply"]')?.disabled ?? null, state: document.querySelector('[data-testid="source-table-apply"]')?.getAttribute('data-apply-state') || null, text: document.querySelector('[data-testid="source-table-apply"]')?.innerText?.trim() || null },
      applyHint: document.querySelector('[data-testid="source-table-apply-hint"]')?.innerText || null,
      validation: validation ? {
        phase: validation.getAttribute('data-phase'),
        status: validation.getAttribute('data-status'),
        compileOk: validation.getAttribute('data-compile-ok'),
        stale: validation.getAttribute('data-stale'),
        summary: document.querySelector('[data-testid="source-table-validation-summary"]')?.innerText || '',
        candidateReady: document.querySelector('[data-testid="source-table-candidate"]')?.getAttribute('data-candidate-ready') || null,
        checks: [...document.querySelectorAll('[data-testid^="source-table-check-"]')].map((c) => ({ id: c.getAttribute('data-testid'), status: c.getAttribute('data-check-status') || '' })),
      } : null,
      stale: !!document.querySelector('[data-testid="source-table-stale"]'),
      readonlyBadge: !!document.querySelector('[data-testid="source-table-readonly-badge"]'),
      readonlyBanner: document.querySelector('[data-testid="source-table-readonly"]')?.innerText?.replace(/\n+/g, ' | ').slice(0, 280) || null,
      reasons: [...document.querySelectorAll('[data-testid^="source-table-reason-"]')].map((el) => el.innerText),
      inputs: document.querySelectorAll('[data-testid="source-table-grid"] input').length,
      readonlyCells: document.querySelectorAll('[data-testid="source-table-grid"] [data-readonly="true"]').length,
      dirs: [...document.querySelectorAll('[data-testid^="source-table-direction-"]')].map((el) => ({ id: el.getAttribute('data-testid'), value: el.value, source: el.getAttribute('data-direction-source'), disabled: el.disabled })),
      highlightToggle: { checked: document.querySelector('[data-testid="source-table-highlight-toggle"]')?.getAttribute('aria-checked') || null, disabled: document.querySelector('[data-testid="source-table-highlight-toggle"]')?.disabled ?? null },
      cancelDisabled: document.querySelector('[data-testid="source-table-cancel"]')?.disabled ?? null,
      resetDisabled: document.querySelector('[data-testid="source-table-reset"]')?.disabled ?? null,
    };
  });
}

/* ================================ suites ================================ */

export async function runV03Suites(ctx) {
  const { browser, check, freshContext, resetDemoViaSettings, serviceJson, readStore, SHOTS } = ctx;
  const V03_SHOTS = path.join(SHOTS, 'v03');
  fs.mkdirSync(V03_SHOTS, { recursive: true });

  const serverFiles = async (page, projectId) => {
    const res = await serviceJson(page, '/api/fs/projects/' + projectId + '/files?text=1');
    const map = {};
    for (const f of (res.data && res.data.files) || []) if (typeof f.text === 'string') map[f.path] = f.text;
    return map;
  };

  const ensureSeed = async (page) => {
    const res = await serviceJson(page, '/api/fs/projects/proj-geoanchor/files?text=1');
    const main = ((res.data && res.data.files) || []).find((f) => f.path === 'main.tex');
    const pristine = res.status === 200 && main && main.text.includes('fig:overview') && main.text.includes('width=0.92\\linewidth') && !main.text.includes('V03-E2E') && !main.text.includes('E2E_REPLACED');
    if (!pristine) {
      await resetDemoViaSettings(page);
      return true;
    }
    return false;
  };

  const ensurePdflatex = async (page) => {
    await page.getByTestId('activity-settings').click();
    await page.getByTestId('settings-workspace').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.getByTestId('settings-nav-latex').click();
    await page.waitForTimeout(700);
    const current = await page.getByTestId('settings-latex-engine').inputValue();
    if (current !== 'pdflatex') {
      await page.getByTestId('settings-latex-engine').selectOption('pdflatex');
      await page.waitForTimeout(450);
    }
    // Settings is a modal dialog in V0.5+; close it so legacy suites can
    // continue navigating via the activity rail and dashboard.
    if (await page.locator('[role="dialog"]').count()) {
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(400);
    }
    return current;
  };

  const importFixture = async (page, fixture, projectName) => {
    const zipPath = buildFixtureZip(fixture, path.join(V03_SHOTS, 'fixtures', fixture + '.zip'));
    await page.getByTestId('activity-dashboard').click();
    await page.getByTestId('dashboard').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.getByTestId('dashboard-import-latex').click();
    await page.getByTestId('import-project-name').waitFor({ timeout: 5000 });
    await page.getByTestId('import-zip-input').setInputFiles(zipPath);
    await page.getByTestId('import-file-list').waitFor({ timeout: 7000 });
    await page.waitForTimeout(500);
    await page.getByTestId('import-project-name').fill(projectName);
    await page.getByTestId('import-submit').click();
    await page.getByTestId('editor-workspace').waitFor({ timeout: 15000 });
    await page.locator('.monaco-editor').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1400);
    const store = await readStore(page, 'eastex.project.v1');
    const project = (store?.projects || []).find((p) => p.name === projectName);
    if (!project) throw new Error('imported project not found in store: ' + projectName);
    return project.id;
  };

  const onlySuites = String(process.env.E2E_V03_SUITES || '').split(',').map((s) => s.trim()).filter(Boolean);
  const suite = async (title, fn) => {
    console.log('\n' + title);
    if (onlySuites.length) {
      const m = /^\[V0\.3 (\d+)\//.exec(title);
      if (m && !onlySuites.includes(m[1])) {
        console.log('  (skipped by E2E_V03_SUITES=' + onlySuites.join(',') + ')');
        return;
      }
    }
    try {
      await fn();
    } catch (error) {
      await check(title + ' — suite setup', async () => { throw error; });
    }
  };

  /* ============================ V0.3 1/6 — GeoAnchor layout editing ============================ */
  await suite('[V0.3 1/6] Layout editing — GeoAnchor figure property trial / apply / undo / redo / conflict', async () => {
    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    try {
      const seeded = await ensureSeed(page);
      const engineBefore = await ensurePdflatex(page);
      await gotoEditor(page);
      const mainBefore = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
      assertIncludes(mainBefore, 'fig:overview', 'seed GeoAnchor main.tex');
      assertIncludes(mainBefore, 'width=0.92\\linewidth', 'seed GeoAnchor figure width');
      const compile = await compileForLayout(page, { trust: false });
      console.log('    setup: reset=' + seeded + ', engine=' + engineBefore + '->pdflatex, compile=' + compile.status);

      let objects = null;
      let initialGeometry = '';
      let sourceBeforeTrial = '';
      let appliedSource = '';
      let draftIntent = '';

      await check('V0.3 layout edit: GeoAnchor compiles; layout mode lists mapped overlays, inspector and source highlight', async () => {
        await enterLayout(page);
        objects = await layoutObjects(page);
        const ids = objects.items.map((o) => o.id);
        for (const id of ['fig:label:fig:overview', 'tab:label:tab:main-results', 'fig:label:fig:qualitative']) {
          assert(ids.includes(id), 'object list missing ' + id + ' (got: ' + ids.join(', ') + ')');
        }
        assert(objects.items.every((o) => o.mapped === 'true'), 'expected all GeoAnchor floats mapped: ' + JSON.stringify(objects.items.map((o) => [o.id, o.mapped])));
        assert(objects.pdf.length >= 3, 'expected >=3 pdf overlays, got ' + objects.pdf.length);
        await selectLayoutObject(page, 'fig:label:fig:overview');
        const st = await readEditorState(page);
        assertIncludes(st.selectedName, 'fig:overview', 'selected name');
        assert(st.highlightCount > 0, 'source highlight (.ed-layout-range) missing after selecting object');
        assert(st.selectedPdf.includes('fig:label:fig:overview'), 'pdf overlay not selected: ' + JSON.stringify(st.selectedPdf));
        assert(st.activeTab && st.activeTab.includes('main'), 'source tab not open: ' + st.activeTab);
        assert(st.compilePanel === false, 'compile dock should auto-close when entering layout');
        assertIncludes(st.width, '0.92\\linewidth', 'initial inspector width');
        assertIncludes(st.caption, 'Overview of GeoAnchor', 'initial inspector caption');
        initialGeometry = st.geometry || '';
        assertIncludes(initialGeometry, '508', 'initial rendered geometry width');
        const b = await page.evaluate(() => ({
          doubleActive: document.querySelector('[data-testid="layout-prop-layout-double"]')?.getAttribute('aria-pressed'),
          placement: document.querySelector('[data-testid="layout-prop-placement"]')?.value,
          template: document.querySelector('[data-testid="layout-template-notes"]')?.innerText || '',
        }));
        assert(b.doubleActive === 'true', 'double-column layout should be active for figure*');
        assert(b.placement === '__preserve__', 'placement should default to keep current');
        assertIncludes(b.template, 'Default LaTeX article', 'default template notes');
        await page.screenshot({ path: path.join(V03_SHOTS, '01-geoanchor-layout.png') });
      });

      await check('V0.3 layout edit: width preset + caption draft update intent and template checks; source stays untouched', async () => {
        const srcBefore = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        await page.getByTestId('layout-width-preset-62').click();
        await page.waitForTimeout(450);
        await page.getByTestId('layout-caption-input').fill('Overview of GeoAnchor (V03-E2E-OVERVIEW-CAPTION). A frozen CLIP image encoder feeds multi-scale tokens into the Semantic Anchor Bank.');
        await page.waitForTimeout(650);
        const d = await page.evaluate(() => ({
          width: document.querySelector('[data-testid="layout-width-input"]')?.value,
          intent: document.querySelector('[data-testid="layout-intent-summary"]')?.innerText?.replace(/\n+/g, ' | ') || '',
          templateErrors: document.querySelector('[data-testid="layout-template-errors"]')?.innerText || '',
          planWarnings: document.querySelector('[data-testid="layout-plan-warnings"]')?.innerText || '',
          trialDisabled: document.querySelector('[data-testid="layout-trial"]')?.disabled,
          applyHidden: !document.querySelector('[data-testid="layout-apply"]'),
        }));
        assertIncludes(d.width, '0.62\\linewidth', 'draft width');
        assertIncludes(d.intent, '0.62', 'intent summary width');
        assert(d.templateErrors === '', 'unexpected template errors: ' + d.templateErrors);
        assert(d.planWarnings === '', 'unexpected plan warnings: ' + d.planWarnings);
        assert(d.trialDisabled === false, 'trial button should be enabled after draft edits');
        assert(d.applyHidden, 'apply must not be available before a trial');
        draftIntent = d.intent;
        const srcAfter = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assert(srcAfter === srcBefore, 'server source changed while editing draft (before trial/apply)');
        assertIncludes(srcAfter, 'width=0.92\\linewidth', 'source width before trial');
        assertNotIncludes(srcAfter, 'V03-E2E-OVERVIEW-CAPTION', 'source caption before trial');
        await page.screenshot({ path: path.join(V03_SHOTS, '02-geoanchor-draft.png') });
      });

      let trialInfo = null;
      await check('V0.3 layout edit: trial produces candidate PDF, validation checks and source diff; source unchanged before apply', async () => {
        sourceBeforeTrial = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        trialInfo = await runLayoutTrial(page);
        assert(trialInfo.phase === 'done', 'trial phase: ' + trialInfo.phase);
        assert(trialInfo.validationStatus === 'satisfied', 'expected satisfied validation, got ' + trialInfo.validationStatus + ' (' + trialInfo.summary + ')');
        assert(trialInfo.checks.length >= 5, 'expected >=5 validation checks, got ' + trialInfo.checks.length);
        assert(trialInfo.checks.every((c) => c.status === 'pass' || c.status === 'warn'), 'validation check failed: ' + JSON.stringify(trialInfo.checks.filter((c) => c.status !== 'pass' && c.status !== 'warn')));
        assert(trialInfo.candidateBadge === true, 'candidate badge missing after trial');
        assert(trialInfo.pdfKind === 'candidate', 'expected candidate PDF kind, got ' + trialInfo.pdfKind);
        assert(trialInfo.candidateId.length > 0, 'candidate id missing');
        assert(trialInfo.applyDisabled === false, 'apply should be enabled for satisfied trial');
        assertIncludes(trialInfo.pageDelta, '4', 'page delta should reference 4 pages');
        const srcDuring = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assert(srcDuring === sourceBeforeTrial, 'server source changed during trial preview');
        await page.screenshot({ path: path.join(V03_SHOTS, '03-geoanchor-trial.png') });
        await page.getByTestId('layout-diff-open').click();
        await page.getByTestId('layout-diff-modal').waitFor({ timeout: 8000 });
        await page.waitForTimeout(500);
        const diff = await page.evaluate(() => ({
          stats: document.querySelector('[data-testid="layout-diff-stats"]')?.innerText || '',
          files: [...document.querySelectorAll('[data-testid^="layout-diff-file-"]')].map((el) => ({ id: el.getAttribute('data-testid'), text: el.innerText.replace(/\n+/g, ' ').slice(0, 80) })),
          content: document.querySelector('[data-testid="layout-diff-content"]')?.innerText || '',
          error: document.querySelector('[data-testid="layout-diff-error"]')?.innerText || null,
        }));
        assert(diff.error === null, 'diff modal error: ' + diff.error);
        assert(diff.files.some((f) => f.id === 'layout-diff-file-main-tex'), 'diff missing main.tex: ' + JSON.stringify(diff.files));
        assert(diff.stats.length > 0, 'diff stats empty');
        assertIncludes(diff.content, 'V03-E2E-OVERVIEW-CAPTION', 'diff content caption');
        assertIncludes(diff.content, 'width=0.62', 'diff content new width');
        assertIncludes(diff.content, 'width=0.92', 'diff content old width');
        await page.screenshot({ path: path.join(V03_SHOTS, '04-geoanchor-diff.png') });
        await page.getByTestId('layout-diff-close').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="layout-diff-modal"]'), null, { timeout: 8000 });
      });

      await check('V0.3 layout edit: apply writes source, promotes PDF and refreshes map; undo/redo round-trips source and PDF', async () => {
        const applied = await applyLayoutTrial(page);
        assert(applied.pendingBar === false, 'apply should promote candidate (pending bar shown): ' + applied.pendingText);
        assert(applied.inspector === true, 'inspector should stay open after promoted apply');
        assertIncludes(applied.selectedName, 'fig:overview', 'selection preserved after apply');
        assert(applied.candidateBadge === false, 'candidate badge should disappear after apply');
        assert(applied.pdfKind === 'real', 'pdf kind after apply: ' + applied.pdfKind);
        assert(applied.layoutPressed === 'true', 'layout mode should remain active after promoted apply');
        assertIncludes(applied.width, '0.62\\linewidth', 'inspector width after apply');
        assert(applied.geometry !== initialGeometry, 'rendered geometry did not refresh after apply (was ' + initialGeometry + ', now ' + applied.geometry + ')');
        appliedSource = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assertIncludes(appliedSource, 'V03-E2E-OVERVIEW-CAPTION', 'applied caption');
        assertIncludes(appliedSource, 'width=0.62\\linewidth', 'applied width');
        assertNotIncludes(appliedSource, 'width=0.92\\linewidth', 'old width after apply');
        assertNoForcedBreaks(appliedSource, 'applied GeoAnchor source');
        await page.screenshot({ path: path.join(V03_SHOTS, '05-geoanchor-applied.png') });
        // Undo after a promoted apply is stale by design: layout exits and pending-recompile bar appears.
        await page.getByTestId('layout-undo').click();
        await page.waitForSelector('[data-testid="layout-pending-bar"]', { timeout: 30000 });
        await page.waitForTimeout(1600);
        const undone = await readEditorState(page);
        const undoneSource = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assertIncludes(undoneSource, 'width=0.92\\linewidth', 'undo width restore');
        assertNotIncludes(undoneSource, 'V03-E2E-OVERVIEW-CAPTION', 'undo caption restore');
        assertIncludes(undoneSource, 'produces open-vocabulary masks without mask annotations', 'undo original caption');
        assert(undone.inspector === false, 'inspector should close on stale undo');
        assert(undone.layoutPressed === 'false', 'layout mode should exit on stale undo');
        assert(undone.layoutDisabled === true, 'layout edit should be disabled while stale after undo');
        const pending = await page.evaluate(() => ({
          undo: !!document.querySelector('[data-testid="layout-pending-bar"] [data-testid="layout-undo"]'),
          redo: !!document.querySelector('[data-testid="layout-pending-bar"] [data-testid="layout-redo"]'),
          recompile: !!document.querySelector('[data-testid="layout-pending-bar"] [data-testid="layout-recompile"]'),
        }));
        assert(pending.undo && pending.redo && pending.recompile, 'pending bar controls missing: ' + JSON.stringify(pending));
        await page.screenshot({ path: path.join(V03_SHOTS, '06-geoanchor-undone.png') });
        await page.locator('[data-testid="layout-pending-bar"] [data-testid="layout-redo"]').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="layout-pending-bar"]'), null, { timeout: 30000 });
        await page.waitForFunction(() => { const b = document.querySelector('[data-testid="editor-layout-edit"]'); return b && !b.disabled; }, null, { timeout: 45000 });
        await page.waitForTimeout(1800);
        const redone = await readEditorState(page);
        const redoneSource = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assertIncludes(redoneSource, 'V03-E2E-OVERVIEW-CAPTION', 'redo caption restore');
        assertIncludes(redoneSource, 'width=0.62\\linewidth', 'redo width restore');
        assert(redone.pdfKind === 'real', 'pdf kind after redo: ' + redone.pdfKind);
        assert(redone.layoutPressed === 'false', 'layout stays off after redo');
        assert(redone.pendingBar === false, 'pending bar should clear after redo');
        await page.screenshot({ path: path.join(V03_SHOTS, '07-geoanchor-redone.png') });
      });

      await check('V0.3 layout edit: external edit during candidate preview surfaces conflict modal, keeps user edit and refreshes stale state', async () => {
        await page.getByTestId('editor-layout-edit').click();
        await page.getByTestId('layout-inspector').waitFor({ timeout: 15000 });
        await page.getByTestId('layout-object-list').waitFor({ timeout: 15000 });
        await page.waitForTimeout(900);
        await selectLayoutObject(page, 'fig:label:fig:overview');
        await page.getByTestId('layout-caption-input').fill('Overview of GeoAnchor (V03-E2E-CONFLICT-CAPTION). A frozen CLIP image encoder feeds multi-scale tokens.');
        await page.waitForTimeout(600);
        const trial = await runLayoutTrial(page);
        assert(trial.validationStatus === 'satisfied', 'conflict setup trial not satisfied: ' + trial.validationStatus);
        await page.locator('.monaco-editor').click();
        await page.keyboard.press('Control+End');
        await page.keyboard.type('\n% V03-E2E-CONCURRENT-EDIT\n');
        await page.waitForTimeout(1700);
        const storeAfterEdit = await readStore(page, 'eastex.project.v1');
        const docAfterEdit = ((storeAfterEdit && storeAfterEdit.documents) || []).find((d) => d.path === 'main.tex')?.content || '';
        assertIncludes(docAfterEdit, 'V03-E2E-CONCURRENT-EDIT', 'concurrent edit missing from store');
        await page.getByTestId('layout-apply').click();
        await page.getByTestId('layout-conflict-modal').waitFor({ timeout: 15000 });
        await page.waitForTimeout(700);
        const modal = await page.evaluate(() => ({
          message: document.querySelector('[data-testid="layout-conflict-message"]')?.innerText || '',
          fingerprints: document.querySelector('[data-testid="layout-conflict-fingerprints"]')?.innerText || '',
          dismiss: !!document.querySelector('[data-testid="layout-conflict-dismiss"]'),
          trialPanel: !!document.querySelector('[data-testid="layout-trial-panel"]'),
        }));
        assert(modal.message.length > 0, 'conflict message empty');
        assert(modal.dismiss, 'conflict dismiss button missing');
        assert(modal.fingerprints.length > 0, 'conflict fingerprints missing');
        const srcAtConflict = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assertNotIncludes(srcAtConflict, 'V03-E2E-CONFLICT-CAPTION', 'conflict candidate must not be applied');
        assertIncludes(srcAtConflict, 'V03-E2E-CONCURRENT-EDIT', 'concurrent edit not persisted to server');
        assertIncludes(srcAtConflict, 'width=0.62\\linewidth', 'previous applied width should remain');
        await page.screenshot({ path: path.join(V03_SHOTS, '08-geoanchor-conflict.png') });
        await page.getByTestId('layout-conflict-dismiss').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="layout-conflict-modal"]'), null, { timeout: 15000 });
        await page.waitForTimeout(2300);
        const after = await readEditorState(page);
        const srcAfter = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assert(after.inspector === false, 'inspector should close after conflict dismiss');
        assert(after.layoutPressed === 'false', 'layout should exit after conflict dismiss');
        assert(after.layoutDisabled === true, 'layout edit should be disabled while stale after conflict');
        assert(after.mapBanner && after.mapBanner.length > 0, 'stale map banner missing after conflict dismiss');
        assert(after.toasts.some((t) => t.includes('已刷新') || /refreshed/i.test(t)), 'refresh toast missing: ' + JSON.stringify(after.toasts));
        assertIncludes(srcAfter, 'V03-E2E-CONCURRENT-EDIT', 'concurrent edit lost after dismiss');
        assertNotIncludes(srcAfter, 'V03-E2E-CONFLICT-CAPTION', 'conflict caption leaked into source');
        await page.screenshot({ path: path.join(V03_SHOTS, '09-geoanchor-stale.png') });
      });

      await check('V0.3 layout edit: source never gains [H]/clearpage/forced breaks and the suite has no console errors', async () => {
        const finalSrc = (await serverFiles(page, 'proj-geoanchor'))['main.tex'] || '';
        assertNoForcedBreaks(finalSrc, 'final GeoAnchor source');
        assertNoForcedBreaks(appliedSource, 'applied GeoAnchor source');
        assertNoForcedBreaks(mainBefore, 'seed GeoAnchor source');
        assert(errors.length === 0, 'console errors: ' + errors.slice(0, 5).join(' || '));
      });
      void draftIntent;
    } finally {
      await browserCtx.close().catch(() => undefined);
    }
  });

  /* ============================ V0.3 2/6 — Source table editing ============================ */
  await suite('[V0.3 2/6] Source table editing — tables fixture (standard editable + complex read-only)', async () => {
    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    try {
      await ensureSeed(page);
      await ensurePdflatex(page);
      const projectId = await importFixture(page, 'tables', 'V03 Tables');
      const compile = await compileForLayout(page, { trust: true });
      console.log('    setup: tables project=' + projectId + ', compile=' + compile.status);

      await check('V0.3 source table: tables fixture compiles; standard table opens in SourceTableEditor with highlight plan and inferred directions', async () => {
        await enterLayout(page);
        const objs = await layoutObjects(page);
        const ids = objs.items.map((o) => o.id);
        for (const id of ['tab:label:tab:standard', 'tab:label:tab:wide-standard', 'tab:label:tab:complex-readonly']) {
          assert(ids.includes(id), 'missing table object ' + id + ' (got: ' + ids.join(', ') + ')');
        }
        await selectLayoutObject(page, 'tab:label:tab:standard');
        assert(await page.getByTestId('layout-open-table').isEnabled(), 'layout-open-table should be enabled for standard table');
        await page.getByTestId('layout-open-table').click();
        await page.getByTestId('source-table-editor').waitFor({ timeout: 10000 });
        await page.waitForTimeout(700);
        const t = await readTableUi(page);
        assert(t.editable === 'full', 'standard table should be editable, got ' + t.editable);
        assert(t.readonly === 'false', 'standard table marked read-only');
        assertIncludes(t.title, 'tab:standard', 'table title');
        assert(t.env === 'table', 'table env: ' + t.env);
        assertIncludes(t.position, 'main.tex:', 'table source position');
        assert(t.grid.rows === '5', 'expected 5 rows (header + 4 data), got ' + t.grid.rows);
        assert(t.grid.columns === '4', 'expected 4 columns, got ' + t.grid.columns);
        assert(t.cell1_1 && t.cell1_1.value === '39.4', 'Baseline mIoU initial value: ' + JSON.stringify(t.cell1_1));
        assert(t.cell4_1 && t.cell4_1.value === '48.6', 'GeoAnchor mIoU initial value: ' + JSON.stringify(t.cell4_1));
        assert(t.planSummaryData.highlights === '6', 'initial plan should add 6 highlight changes, got ' + t.planSummaryData.highlights);
        assert(t.planSummaryData.edited === '0', 'initial plan should have 0 value edits, got ' + t.planSummaryData.edited);
        assert(t.applyState === 'no-trial', 'initial apply state: ' + t.applyState);
        assert(t.applyButton.disabled === true, 'apply should be disabled before trial');
        assert(t.trialButton.disabled === false, 'trial should be enabled');
        assert(t.dirs.length === 4, 'expected 4 direction selects, got ' + t.dirs.length);
        const dir1 = t.dirs.find((d) => d.id === 'source-table-direction-1');
        assert(dir1 && dir1.value === 'max', 'mIoU direction should infer max: ' + JSON.stringify(dir1));
        await page.screenshot({ path: path.join(V03_SHOTS, '10-table-editor.png') });
      });

      await check('V0.3 source table: editing a numeric value updates best/second highlights, plan summary, LaTeX preview and keeps source unchanged', async () => {
        const beforeSrc = (await serverFiles(page, projectId))['main.tex'] || '';
        await page.getByTestId('source-table-cell-1-1').fill('60.0');
        await page.waitForTimeout(750);
        const t = await readTableUi(page);
        assert(t.cell1_1 && t.cell1_1.value === '60.0', 'edited cell value: ' + JSON.stringify(t.cell1_1));
        assert(t.cell1_1.highlight === 'best', 'Baseline mIoU should become best, got ' + t.cell1_1.highlight);
        assert(t.cell4_1 && t.cell4_1.highlight === 'second', 'GeoAnchor mIoU should become second, got ' + (t.cell4_1 && t.cell4_1.highlight));
        assert(t.cell2_1 && t.cell2_1.highlight === 'none', 'SCLIP mIoU should lose highlight, got ' + (t.cell2_1 && t.cell2_1.highlight));
        assert(t.editedCells === '1', 'edited cells count: ' + t.editedCells);
        assert(t.highlightChanges === '6', 'highlight changes count: ' + t.highlightChanges);
        assert(Number(t.patches) >= 1, 'expected patches >= 1, got ' + t.patches);
        assert(t.planSummaryData.edited === '1', 'plan summary data-edited-cells: ' + t.planSummaryData.edited);
        assert(t.planSummaryData.highlights === '6', 'plan summary data-highlight-changes: ' + t.planSummaryData.highlights);
        assert(t.planSummary.length > 0, 'plan summary empty');
        assert(t.change11 && t.change11.includes('39.4') && t.change11.includes('60.0'), 'value change preview missing before/after: ' + t.change11);
        assert(t.highlightChange11, 'highlight change preview for cell 1-1 missing');
        assert(t.highlightChange41, 'highlight change preview for cell 4-1 missing');
        assert(t.trialButton.disabled === false, 'trial should be enabled after edit');
        assert(t.applyButton.disabled === true, 'apply must stay disabled before trial');
        const afterSrc = (await serverFiles(page, projectId))['main.tex'] || '';
        assert(afterSrc === beforeSrc, 'server source changed before trial/apply');
        assertIncludes(afterSrc, 'Baseline & 39.4', 'source Baseline row unchanged');
        assertNotIncludes(afterSrc, '60.0', '60.0 leaked into source before apply');
        await page.screenshot({ path: path.join(V03_SHOTS, '11-table-edited.png') });
      });

      await check('V0.3 source table: trial validates candidate; apply writes the value and the real PDF reflects it', async () => {
        await page.getByTestId('source-table-trial').click();
        await page.waitForSelector('[data-testid="source-table-validation"][data-phase="done"], [data-testid="layout-trial-error"]', { timeout: 180000 });
        await page.waitForTimeout(850);
        const trialState = await readTableUi(page);
        const layoutTrial = await readEditorState(page);
        assert(trialState.validation && trialState.validation.phase === 'done', 'table validation not done: ' + JSON.stringify(trialState.validation));
        assert(['satisfied', 'partial'].includes(trialState.validation.status), 'table trial validation status: ' + (trialState.validation && trialState.validation.status) + ' summary=' + (trialState.validation && trialState.validation.summary));
        assert(trialState.validation.candidateReady === 'true', 'candidate not ready: ' + (trialState.validation && trialState.validation.candidateReady));
        assert(trialState.validation.checks.length >= 2, 'expected table validation checks, got ' + trialState.validation.checks.length);
        assert(layoutTrial.candidateBadge === true && layoutTrial.pdfKind === 'candidate', 'candidate PDF state missing after table trial');
        const srcDuring = (await serverFiles(page, projectId))['main.tex'] || '';
        assertNotIncludes(srcDuring, '60.0', 'source changed during table trial');
        await page.screenshot({ path: path.join(V03_SHOTS, '12-table-trial.png') });
        const applied = await applySourceTable(page);
        const srcAfter = (await serverFiles(page, projectId))['main.tex'] || '';
        assertIncludes(srcAfter, '60.0', 'applied value 60.0 missing from source');
        assertNotIncludes(srcAfter, 'Baseline & 39.4', 'old Baseline value still in source');
        assertNoForcedBreaks(srcAfter, 'tables source after apply');
        const pdfHasValue = await waitForPdfText(page, '60.0', 30000);
        assert(pdfHasValue, 'real PDF text layer does not contain applied value 60.0');
        assert(applied.state.tableEditor === false, 'table editor should close after apply');
        assert(applied.state.inspector === true || applied.state.pendingBar === true, 'expected inspector or pending bar after table apply');
        console.log('    table apply: recompiled=' + applied.recompiled + ', pdfHas60.0=' + pdfHasValue);
        await page.screenshot({ path: path.join(V03_SHOTS, '13-table-applied.png') });
      });

      await check('V0.3 source table: complex table opens read-only with reasons and blocks trial/apply', async () => {
        const st = await readEditorState(page);
        if (!st.inspector) {
          await page.waitForFunction(() => { const b = document.querySelector('[data-testid="editor-layout-edit"]'); return b && !b.disabled; }, null, { timeout: 45000 });
          await enterLayout(page);
        }
        await selectLayoutObject(page, 'tab:label:tab:complex-readonly');
        await page.waitForTimeout(500);
        const hint = await page.evaluate(() => ({
          complexHint: document.querySelector('[data-testid="layout-table-complex"]')?.innerText || '',
          openDisabled: document.querySelector('[data-testid="layout-open-table"]')?.disabled ?? null,
        }));
        assert(hint.complexHint.length > 0, 'layout-table-complex hint missing for complex table');
        assert(hint.openDisabled === false, 'complex table should still be openable read-only');
        await page.getByTestId('layout-open-table').click();
        await page.getByTestId('source-table-editor').waitFor({ timeout: 10000 });
        await page.waitForTimeout(700);
        const t = await readTableUi(page);
        assert(t.editable === 'readonly', 'complex table editability: ' + t.editable);
        assert(t.readonly === 'true', 'complex table should be marked read-only');
        assert(t.readonlyBadge === true, 'read-only badge missing');
        assert(t.readonlyBanner && t.readonlyBanner.length > 0, 'read-only banner missing');
        assert(t.reasons.length >= 1, 'read-only reasons missing');
        assert(t.reasons.some((r) => r.includes('multicolumn')), 'expected multicolumn reason, got: ' + JSON.stringify(t.reasons));
        assert(t.inputs === 0, 'complex table should have no editable inputs, found ' + t.inputs);
        assert(t.readonlyCells > 0, 'complex table cells should be readonly divs');
        assert(t.trialButton.disabled === true, 'trial should be disabled for read-only table');
        assert(t.applyButton.disabled === true, 'apply should be disabled for read-only table');
        assert(t.cancelDisabled === true, 'cancel should be disabled for read-only table');
        assert(t.dirs.every((d) => d.disabled), 'direction selects should be disabled for read-only table');
        assert(t.highlightToggle.disabled === true, 'highlight toggle should be disabled for read-only table');
        assert(t.planSummary.length > 0, 'read-only plan summary missing');
        await page.screenshot({ path: path.join(V03_SHOTS, '14-table-readonly.png') });
        await page.getByTestId('layout-table-editor-back').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="source-table-editor"]'), null, { timeout: 8000 });
        await page.getByTestId('layout-inspector').waitFor({ timeout: 8000 });
      });

      await check('V0.3 source table: no forbidden layout commands and no console errors', async () => {
        const src = (await serverFiles(page, projectId))['main.tex'] || '';
        assertNoForcedBreaks(src, 'tables source');
        assert(errors.length === 0, 'console errors: ' + errors.slice(0, 5).join(' || '));
      });
    } finally {
      await browserCtx.close().catch(() => undefined);
    }
  });

  /* ============================ V0.3 3/6 — Two-column switch & drag intent ============================ */
  await suite('[V0.3 3/6] Two-column floats — single→double switch (twocol-floats) and drag-to-zone intent (cross-page)', async () => {
    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    try {
      await ensureSeed(page);
      await ensurePdflatex(page);
      const twocolId = await importFixture(page, 'twocol-floats', 'V03 Twocol');
      const twocolCompile = await compileForLayout(page, { trust: true });
      let twocolSource = '';
      await check('V0.3 two-column: single-column figure switches to figure* via trial and confirm-gated apply; PDF/map refresh', async () => {
        await enterLayout(page);
        const objs = await layoutObjects(page);
        const ids = objs.items.map((o) => o.id);
        for (const id of ['fig:label:fig:wide', 'tab:label:tab:wide', 'fig:label:fig:single', 'tab:label:tab:single']) {
          assert(ids.includes(id), 'twocol object missing ' + id + ' (got: ' + ids.join(', ') + ')');
        }
        await selectLayoutObject(page, 'fig:label:fig:single');
        const before = await page.evaluate(() => ({
          width: document.querySelector('[data-testid="layout-width-input"]')?.value,
          singleActive: document.querySelector('[data-testid="layout-prop-layout-single"]')?.getAttribute('aria-pressed'),
          doubleActive: document.querySelector('[data-testid="layout-prop-layout-double"]')?.getAttribute('aria-pressed'),
          doubleDisabled: document.querySelector('[data-testid="layout-prop-layout-double"]')?.disabled,
        }));
        assertIncludes(before.width, '0.86\\linewidth', 'single figure width');
        assert(before.singleActive === 'true' && before.doubleActive === 'false' && before.doubleDisabled === false, 'unexpected initial layout buttons: ' + JSON.stringify(before));
        const srcBefore = (await serverFiles(page, twocolId))['main.tex'] || '';
        assertIncludes(srcBefore, '\\begin{figure}[t]', 'initial single-column figure env');
        await page.getByTestId('layout-prop-layout-double').click();
        await page.waitForTimeout(700);
        const intent = await page.evaluate(() => ({
          intent: document.querySelector('[data-testid="layout-intent-summary"]')?.innerText?.replace(/\n+/g, ' | ') || '',
          trialDisabled: document.querySelector('[data-testid="layout-trial"]')?.disabled ?? null,
          templateErrors: document.querySelector('[data-testid="layout-template-errors"]')?.innerText || '',
        }));
        assert(intent.templateErrors === '', 'unexpected template errors after switch: ' + intent.templateErrors);
        assert(intent.trialDisabled === false, 'trial should be enabled after single->double switch');
        assert(intent.intent.length > 0, 'intent summary missing after switch');
        const trial = await runLayoutTrial(page);
        assert(trial.phase === 'done', 'switch trial phase: ' + trial.phase);
        assert(['satisfied', 'partial'].includes(trial.validationStatus), 'switch trial validation status: ' + trial.validationStatus + ' (' + trial.summary + ')');
        assert(trial.candidateBadge === true && trial.pdfKind === 'candidate', 'candidate PDF missing during switch trial');
        assert(trial.checks.some((c) => c.id === 'layout-validation-check-column-layout' && c.status === 'pass'), 'column layout check should pass: ' + JSON.stringify(trial.checks));
        const srcDuring = (await serverFiles(page, twocolId))['main.tex'] || '';
        assert(srcDuring === srcBefore, 'source changed during switch trial');
        await page.screenshot({ path: path.join(V03_SHOTS, '15-twocol-switch-trial.png') });
        const applied = await applyLayoutTrial(page);
        assert(applied.pendingBar === false, 'switch apply should promote candidate: ' + applied.pendingText);
        assert(applied.candidateBadge === false && applied.pdfKind === 'real', 'candidate PDF not cleared after switch apply');
        twocolSource = (await serverFiles(page, twocolId))['main.tex'] || '';
        assertIncludes(twocolSource, '\\begin{figure*}[t]', 'switched figure* env');
        assertIncludes(twocolSource, '\\end{figure*}', 'switched figure* end');
        assertIncludes(twocolSource, 'SINGLE-FIGURE-CAPTION', 'figure caption preserved');
        assertIncludes(twocolSource, 'width=0.86\\linewidth', 'figure width preserved');
        assertNoForcedBreaks(twocolSource, 'twocol source after switch');
        assert(applied.pdfPages >= 2, 'expected rendered PDF pages after switch, got ' + applied.pdfPages);
        await page.screenshot({ path: path.join(V03_SHOTS, '16-twocol-switched.png') });
      });
      const crossId = await importFixture(page, 'cross-page', 'V03 Cross');
      const crossCompile = await compileForLayout(page, { trust: true });
      console.log('    setup: twocol=' + twocolId + '/' + twocolCompile.status + ', cross-page=' + crossId + '/' + crossCompile.status);
      let crossSource = '';
      await check('V0.3 drag: dragging a cross-page float to the page-top zone auto-trials, validates and applies a placement/move patch', async () => {
        await enterLayout(page);
        const objs = await layoutObjects(page);
        const target = objs.items.find((o) => o.id === 'fig:label:fig:crosspage') || objs.items.find((o) => o.id.startsWith('fig:'));
        assert(target, 'no cross-page figure found: ' + JSON.stringify(objs.items.map((o) => o.id)));
        const targetPdf = objs.pdf.find((p) => p.id === target.id);
        assert(targetPdf, 'no PDF overlay for ' + target.id);
        await selectLayoutObject(page, target.id);
        const srcBefore = (await serverFiles(page, crossId))['main.tex'] || '';
        assertIncludes(srcBefore, '\\begin{figure}[b]', 'initial bottom figure env');
        const drag = await dragObjectToVisibleZone(page, target.id, ['page-top', 'page-bottom']);
        assert(drag.picked.key === 'page-top', 'expected visible page-top zone, got ' + drag.picked.id + ' (' + drag.picked.key + ')');
        assert(drag.during.ghost, 'drag ghost missing during drop');
        assert(drag.during.ghost.key === 'page-top', 'drag ghost zone key mismatch: ' + JSON.stringify(drag.during.ghost));
        await page.waitForSelector('[data-testid="layout-trial-panel"]', { timeout: 12000 });
        await page.waitForTimeout(600);
        const draft = await page.evaluate(() => ({
          target: document.querySelector('[data-testid="layout-draft-target"]')?.innerText?.replace(/\n+/g, ' | ') || '',
          intent: document.querySelector('[data-testid="layout-intent-summary"]')?.innerText?.replace(/\n+/g, ' | ') || '',
          targetBadge: document.querySelector('[data-testid="layout-intent-target"]')?.innerText || '',
        }));
        assert(draft.target.length > 0, 'drag draft target missing');
        assertIncludes(draft.intent, '[t]', 'drag intent should set placement [t]');
        assert(draft.targetBadge.length > 0, 'drag intent target badge missing');
        const val = await waitForTrialOutcome(page);
        assert(val.phase === 'done', 'drag trial phase: ' + val.phase);
        assert(['satisfied', 'partial', 'unsatisfied'].includes(val.validationStatus), 'drag validation status: ' + val.validationStatus);
        assert(val.checks.length >= 3, 'expected validation checks for drag, got ' + val.checks.length);
        assert(val.checks.some((c) => c.id === 'layout-validation-check-template' && c.status === 'pass'), 'template check should pass: ' + JSON.stringify(val.checks));
        assert(val.checks.some((c) => c.id === 'layout-validation-check-placement' && c.status === 'pass'), 'placement check should pass: ' + JSON.stringify(val.checks));
        assert(val.applyDisabled === false, 'apply should be enabled for drag trial');
        const srcDuring = (await serverFiles(page, crossId))['main.tex'] || '';
        assert(srcDuring === srcBefore, 'source changed during drag trial');
        await page.screenshot({ path: path.join(V03_SHOTS, '17-drag-trial.png') });
        const applied = await applyLayoutTrial(page);
        const recompiled = await recompilePendingIfNeeded(page);
        crossSource = (await serverFiles(page, crossId))['main.tex'] || '';
        assert(crossSource !== srcBefore, 'drag apply did not change source');
        assertNoForcedBreaks(crossSource, 'cross-page source after drag apply');
        assertIncludes(crossSource, 'CROSSPAGE-FIGURE-CAPTION', 'caption preserved after drag apply');
        assertIncludes(crossSource, '\\begin{figure*}[t]', 'drag moved figure to page-top as full-width figure*');
        assertNotIncludes(crossSource, '\\begin{figure}[b]', 'old bottom figure env should be gone after drag apply');
        assert(applied.pendingBar === false || recompiled === true, 'drag apply should promote candidate or recompile');
        await page.screenshot({ path: path.join(V03_SHOTS, '18-drag-applied.png') });
      });
      await check('V0.3 two-column/drag: sources stay free of [H]/clearpage and the suite has no console errors', async () => {
        if (!twocolSource) twocolSource = (await serverFiles(page, twocolId))['main.tex'] || '';
        if (!crossSource) crossSource = (await serverFiles(page, crossId))['main.tex'] || '';
        assertNoForcedBreaks(twocolSource, 'twocol source');
        assertNoForcedBreaks(crossSource, 'cross-page source');
        assert(errors.length === 0, 'console errors: ' + errors.slice(0, 5).join(' || '));
      });
    } finally {
      await browserCtx.close().catch(() => undefined);
    }
  });

  /* ============================ V0.3 4/6 — Restricted template ============================ */
  await suite('[V0.3 4/6] Restricted template — profile notes, blocked intents and allowed caption trial', async () => {
    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    try {
      await ensureSeed(page);
      await ensurePdflatex(page);
      const projectId = await importFixture(page, 'restricted-template', 'V03 Restricted');
      const compile = await compileForLayout(page, { trust: true });
      console.log('    setup: restricted project=' + projectId + ', compile=' + compile.status);
      let sourceBeforeTrial = '';
      let figId = '';
      await check('V0.3 restricted template: notes from eastex-template.md, allowed [t] only, disabled width/centering/star, caption enabled', async () => {
        await enterLayout(page);
        const objs = await layoutObjects(page);
        const ids = objs.items.map((o) => o.id);
        assert(ids.includes('fig:label:fig:restricted') && ids.includes('tab:label:tab:restricted'), 'restricted objects missing: ' + ids.join(', '));
        figId = 'fig:label:fig:restricted';
        await selectLayoutObject(page, figId);
        const c = await page.evaluate(() => ({
          widthDisabled: document.querySelector('[data-testid="layout-width-input"]')?.disabled ?? null,
          widthReason: document.querySelector('[data-testid="layout-width-disabled-reason"]')?.innerText || '',
          widthPresetDisabled: document.querySelector('[data-testid="layout-width-preset-62"]')?.disabled ?? null,
          doubleDisabled: document.querySelector('[data-testid="layout-prop-layout-double"]')?.disabled ?? null,
          doubleTitle: document.querySelector('[data-testid="layout-prop-layout-double"]')?.getAttribute('title') || '',
          centeringDisabled: document.querySelector('[data-testid="layout-prop-centering"]')?.disabled ?? null,
          placementOptions: [...(document.querySelector('[data-testid="layout-prop-placement"]')?.options || [])].map((o) => o.value),
          placementDisabled: document.querySelector('[data-testid="layout-prop-placement"]')?.disabled ?? null,
          captionDisabled: document.querySelector('[data-testid="layout-caption-input"]')?.disabled ?? null,
          templateNotes: document.querySelector('[data-testid="layout-template-notes"]')?.innerText || '',
          trialDisabled: document.querySelector('[data-testid="layout-trial"]')?.disabled ?? null,
        }));
        assert(c.widthDisabled === true, 'width input should be disabled by template');
        assert(c.widthReason.length > 0, 'width disabled reason missing');
        assert(c.widthPresetDisabled === true, 'width presets should be disabled by template');
        assert(c.doubleDisabled === true, 'double-column switch should be disabled by allowStar=false');
        assert(c.doubleTitle.length > 0, 'double-column disabled title missing');
        assert(c.centeringDisabled === true, 'centering toggle should be disabled by template');
        assert(JSON.stringify(c.placementOptions) === JSON.stringify(['__preserve__', '__remove__', 't']), 'placement options should be top-only: ' + JSON.stringify(c.placementOptions));
        assert(c.placementDisabled === false, 'placement change should be allowed by template');
        assert(c.captionDisabled === false, 'caption should remain editable');
        assert(c.trialDisabled === true, 'trial should be disabled with no changes');
        for (const needle of ['Restricted Conference Template', 'eastex-template.md', 'Only top-placed floats [t]', 'Starred full-width figure*/table* environments are not allowed', 'Figure width and centering are fixed']) {
          assertIncludes(c.templateNotes, needle, 'template notes');
        }
        await page.screenshot({ path: path.join(V03_SHOTS, '19-restricted-template.png') });
      });
      await check('V0.3 restricted template: blocked page-bottom drag is rejected without a trial; allowed caption edit trials and validates', async () => {
        sourceBeforeTrial = (await serverFiles(page, projectId))['main.tex'] || '';
        const drag = await dragObjectToVisibleZone(page, figId, ['page-bottom']);
        assert(drag.picked.key === 'page-bottom', 'expected page-bottom zone, got ' + drag.picked.id);
        assert(drag.picked.blocked === 'true', 'page-bottom zone should be marked blocked by template');
        assert(drag.during.ghost && drag.during.ghost.key === 'page-bottom', 'blocked drag ghost missing: ' + JSON.stringify(drag.during.ghost));
        assert(drag.during.blockedBanner && drag.during.blockedBanner.length > 0, 'blocked drop banner missing during drag');
        assert(drag.during.activeZones.some((z) => z.blocked === 'true'), 'active zone should be marked blocked: ' + JSON.stringify(drag.during.activeZones));
        await page.waitForTimeout(1000);
        const afterDrop = await page.evaluate(() => ({
          trialPanel: !!document.querySelector('[data-testid="layout-trial-panel"]'),
          toasts: [...document.querySelectorAll('[data-testid="toast"]')].map((el) => el.innerText.replace(/\n+/g, ' | ').slice(0, 140)),
          blocked: document.querySelector('[data-testid="pdf-layout-blocked"]')?.innerText || '',
          draftTarget: !!document.querySelector('[data-testid="layout-draft-target"]'),
        }));
        assert(afterDrop.trialPanel === false, 'blocked drop must not start a trial');
        assert(afterDrop.toasts.length > 0, 'blocked drop toast missing');
        assert(afterDrop.blocked.length > 0, 'blocked drop banner missing after drop');
        assert(afterDrop.draftTarget === false, 'blocked drop must not set a draft target');
        const srcAfterDrop = (await serverFiles(page, projectId))['main.tex'] || '';
        assert(srcAfterDrop === sourceBeforeTrial, 'source changed after blocked drop');
        await page.screenshot({ path: path.join(V03_SHOTS, '20-restricted-blocked-drag.png') });
        await page.getByTestId('layout-caption-input').fill('RESTRICTED-FIGURE-CAPTION: V03-E2E-RESTRICTED-CAPTION top-only placement fixture.');
        await page.waitForTimeout(650);
        const draft = await page.evaluate(() => ({
          intent: document.querySelector('[data-testid="layout-intent-summary"]')?.innerText?.replace(/\n+/g, ' | ') || '',
          trialDisabled: document.querySelector('[data-testid="layout-trial"]')?.disabled ?? null,
          templateErrors: document.querySelector('[data-testid="layout-template-errors"]')?.innerText || '',
        }));
        assert(draft.trialDisabled === false, 'trial should be enabled for allowed caption edit');
        assert(draft.templateErrors === '', 'unexpected template errors: ' + draft.templateErrors);
        const trial = await runLayoutTrial(page);
        assert(trial.phase === 'done', 'caption trial phase: ' + trial.phase);
        assert(trial.validationStatus === 'satisfied', 'expected satisfied caption trial, got ' + trial.validationStatus + ' (' + trial.summary + ')');
        assert(trial.candidateBadge === true && trial.pdfKind === 'candidate', 'candidate PDF missing after allowed trial');
        assert(trial.checks.some((c) => c.id === 'layout-validation-check-template' && c.status === 'pass'), 'template validation check should pass');
        const srcDuring = (await serverFiles(page, projectId))['main.tex'] || '';
        assertIncludes(srcDuring, 'RESTRICTED-FIGURE-CAPTION: top-only placement fixture.', 'source caption should remain original before apply');
        assertIncludes(srcDuring, '\\begin{figure}[t]', 'source figure placement preserved');
        await page.screenshot({ path: path.join(V03_SHOTS, '21-restricted-caption-trial.png') });
      });
      await check('V0.3 restricted template: source keeps [t] and never gains figure*/[H]/clearpage; no console errors', async () => {
        const src = (await serverFiles(page, projectId))['main.tex'] || '';
        assertIncludes(src, '\\begin{figure}[t]', 'restricted figure env');
        assertIncludes(src, '\\begin{table}[t]', 'restricted table env');
        assertNotIncludes(src, 'figure*', 'restricted source must not gain figure*');
        assertNotIncludes(src, 'table*', 'restricted source must not gain table*');
        assertNoForcedBreaks(src, 'restricted source');
        assert(errors.length === 0, 'console errors: ' + errors.slice(0, 5).join(' || '));
      });
    } finally {
      await browserCtx.close().catch(() => undefined);
    }
  });

  /* ============================ V0.3 5/6 — Ambiguity (dup-missing) ============================ */
  await suite('[V0.3 5/6] Ambiguity handling — dup-missing fixture (manual selection, no guessing)', async () => {
    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    try {
      await ensureSeed(page);
      await ensurePdflatex(page);
      const projectId = await importFixture(page, 'dup-missing', 'V03 Dup');
      const compile = await compileForLayout(page, { trust: true });
      console.log('    setup: dup-missing project=' + projectId + ', compile=' + compile.status);
      let sourceBefore = '';
      await check('V0.3 ambiguity: duplicate-caption figures are ambiguous/low; caption-less table warns; manual list selection works', async () => {
        await enterLayout(page);
        const objs = await layoutObjects(page);
        assert(objs.items.length === 3, 'expected 3 objects, got ' + objs.items.length + ': ' + JSON.stringify(objs.items.map((o) => o.id)));
        sourceBefore = (await serverFiles(page, projectId))['main.tex'] || '';
        const figItems = objs.items.filter((o) => o.id.startsWith('fig:'));
        const tabItems = objs.items.filter((o) => o.id.startsWith('tab:'));
        assert(figItems.length === 2 && tabItems.length === 1, 'unexpected object mix: ' + JSON.stringify(objs.items.map((o) => o.id)));
        const figOverlays = objs.pdf.filter((p) => p.id.startsWith('fig:'));
        assert(figOverlays.length === 2, 'expected 2 figure overlays, got ' + figOverlays.length);
        assert(figOverlays.every((p) => p.ambiguous === 'true' && p.low === 'true'), 'duplicate-caption figures should be flagged ambiguous+low: ' + JSON.stringify(figOverlays));
        for (const fig of figItems) {
          await selectLayoutObject(page, fig.id);
          const m = await page.evaluate(() => ({
            warningKind: document.querySelector('[data-testid="layout-manual-warning"]')?.getAttribute('data-warning-kind') || null,
            warningText: document.querySelector('[data-testid="layout-manual-warning"]')?.innerText || '',
            confidence: document.querySelector('[data-testid="layout-confidence-badge"]')?.innerText || '',
            mapWarnings: document.querySelector('[data-testid="layout-map-warnings"]')?.innerText || '',
            selectedPdf: [...document.querySelectorAll('[data-testid="pdf-object"][data-selected="true"]')].map((el) => el.getAttribute('data-object-id')),
            selectedWarning: document.querySelector('[data-testid="pdf-layout-selected-warning"]')?.innerText || '',
            highlight: document.querySelectorAll('.ed-layout-range').length,
          }));
          assert(m.warningKind === 'ambiguous', 'expected ambiguous manual warning for ' + fig.id + ', got ' + m.warningKind);
          assert(m.warningText.length > 0, 'manual warning text missing');
          assert(m.confidence.length > 0, 'confidence badge missing');
          assert(/有歧义|ambiguous/i.test(m.confidence), 'confidence badge should mention ambiguity: ' + m.confidence);
          assertIncludes(m.mapWarnings, 'Caption text matches 2 occurrences', 'map warnings for ' + fig.id);
          assertIncludes(m.mapWarnings, 'missing \\label', 'label warning for ' + fig.id);
          assert(m.selectedPdf.includes(fig.id), 'selected PDF overlay mismatch for ' + fig.id + ': ' + JSON.stringify(m.selectedPdf));
          assert(m.selectedWarning.length > 0, 'low-confidence PDF selection warning missing');
          assert(m.highlight > 0, 'source highlight missing for manual selection ' + fig.id);
        }
        await selectLayoutObject(page, tabItems[0].id);
        const t = await page.evaluate(() => ({
          mapWarnings: document.querySelector('[data-testid="layout-map-warnings"]')?.innerText || '',
          selectedName: document.querySelector('[data-testid="layout-selected-name"]')?.innerText || '',
          selectedPdf: [...document.querySelectorAll('[data-testid="pdf-object"][data-selected="true"]')].map((el) => el.getAttribute('data-object-id')),
          highlight: document.querySelectorAll('.ed-layout-range').length,
        }));
        assert(/未命名|Untitled/.test(t.selectedName), 'caption-less table should show untitled name: ' + t.selectedName);
        assertIncludes(t.mapWarnings, 'missing \\caption', 'caption warning for caption-less table');
        assert(/no non-empty \\caption/.test(t.mapWarnings), 'table caption mapping warning missing: ' + t.mapWarnings.slice(0, 180));
        assert(t.selectedPdf.includes(tabItems[0].id), 'table PDF overlay not selected: ' + JSON.stringify(t.selectedPdf));
        assert(t.highlight > 0, 'source highlight missing for table selection');
        const srcNow = (await serverFiles(page, projectId))['main.tex'] || '';
        assert(srcNow === sourceBefore, 'source changed during ambiguity inspection');
        await page.screenshot({ path: path.join(V03_SHOTS, '22-dup-ambiguous.png') });
      });
      await check('V0.3 ambiguity: manual selection never edits source and the suite has no console errors', async () => {
        const src = (await serverFiles(page, projectId))['main.tex'] || '';
        assert(src === sourceBefore, 'source changed during ambiguity suite');
        assertIncludes(src, 'REPEATED-CAPTION', 'fixture caption preserved');
        assert(errors.length === 0, 'console errors: ' + errors.slice(0, 5).join(' || '));
      });
    } finally {
      await browserCtx.close().catch(() => undefined);
    }
  });

  /* ============================ V0.3 6/6 — View controls, badges & locale ============================ */
  await suite('[V0.3 6/6] View controls, badges & locale — fig-single fixture', async () => {
    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    try {
      await ensureSeed(page);
      await ensurePdflatex(page);
      const projectId = await importFixture(page, 'fig-single', 'V03 Fig Single');
      const compile = await compileForLayout(page, { trust: true });
      console.log('    setup: fig-single project=' + projectId + ', compile=' + compile.status);
      await check('V0.3 view controls: maximize source/PDF/restore and hide sidebar/AI toggles work', async () => {
        await gotoEditor(page);
        assert((await page.locator('[data-testid="sidebar"]').count()) > 0, 'sidebar missing before hide test');
        await page.getByTestId('editor-hide-sidebar').click();
        await page.waitForTimeout(600);
        const sidebarHidden = await page.evaluate(() => ({
          pressed: document.querySelector('[data-testid="editor-hide-sidebar"]')?.getAttribute('aria-pressed'),
          sidebar: !!document.querySelector('[data-testid="sidebar"]'),
          files: !!document.querySelector('[data-testid="sidebar-files"]'),
        }));
        assert(sidebarHidden.pressed === 'true', 'hide-sidebar should report aria-pressed=true');
        assert(sidebarHidden.sidebar === false || sidebarHidden.files === false, 'sidebar should be hidden after toggling');
        await page.getByTestId('editor-hide-sidebar').click();
        await page.waitForTimeout(600);
        assert((await page.locator('[data-testid="sidebar"]').count()) > 0, 'sidebar should reappear after toggling back');
        if ((await page.locator('[data-testid="ai-panel"]').count()) === 0) {
          await page.locator('[data-testid="ai-rail-open"]').click().catch(() => undefined);
          await page.waitForTimeout(500);
        }
        assert((await page.locator('[data-testid="ai-panel"]').count()) > 0, 'AI panel should be open before hide test');
        await page.getByTestId('editor-hide-ai').click();
        await page.waitForTimeout(600);
        const aiHidden = await page.evaluate(() => ({
          pressed: document.querySelector('[data-testid="editor-hide-ai"]')?.getAttribute('aria-pressed'),
          panel: !!document.querySelector('[data-testid="ai-panel"]'),
        }));
        assert(aiHidden.pressed === 'true' && aiHidden.panel === false, 'AI panel should hide: ' + JSON.stringify(aiHidden));
        await page.getByTestId('editor-hide-ai').click();
        await page.waitForTimeout(600);
        assert((await page.locator('[data-testid="ai-panel"]').count()) > 0, 'AI panel should reappear after toggling back');
        assert(await page.getByTestId('editor-maximize-restore').isDisabled(), 'restore should be disabled before maximizing');
        await page.getByTestId('editor-maximize-pdf').click();
        await page.waitForTimeout(700);
        let max = await page.evaluate(() => ({
          restoreDisabled: document.querySelector('[data-testid="editor-maximize-restore"]')?.disabled ?? null,
          monaco: !!document.querySelector('.monaco-editor'),
          viewer: !!document.querySelector('[data-testid="real-pdf-viewer"]'),
        }));
        assert(max.restoreDisabled === false, 'restore should be enabled while PDF is maximized');
        assert(max.viewer === true && max.monaco === false, 'PDF maximize should hide source and keep preview: ' + JSON.stringify(max));
        await page.getByTestId('editor-maximize-restore').click();
        await page.waitForTimeout(700);
        max = await page.evaluate(() => ({
          restoreDisabled: document.querySelector('[data-testid="editor-maximize-restore"]')?.disabled ?? null,
          monaco: !!document.querySelector('.monaco-editor'),
          viewer: !!document.querySelector('[data-testid="real-pdf-viewer"]'),
        }));
        assert(max.restoreDisabled === true && max.monaco === true && max.viewer === true, 'restore should return to split view: ' + JSON.stringify(max));
        await page.getByTestId('editor-maximize-source').click();
        await page.waitForTimeout(700);
        max = await page.evaluate(() => ({
          restoreDisabled: document.querySelector('[data-testid="editor-maximize-restore"]')?.disabled ?? null,
          monaco: !!document.querySelector('.monaco-editor'),
          viewer: !!document.querySelector('[data-testid="real-pdf-viewer"]'),
        }));
        assert(max.restoreDisabled === false && max.monaco === true, 'source should be maximized: ' + JSON.stringify(max));
        assert(max.viewer === false, 'PDF viewer should be hidden while source is maximized');
        await page.getByTestId('editor-maximize-restore').click();
        await page.waitForTimeout(700);
        max = await page.evaluate(() => ({
          monaco: !!document.querySelector('.monaco-editor'),
          viewer: !!document.querySelector('[data-testid="real-pdf-viewer"]'),
          layoutDisabled: document.querySelector('[data-testid="editor-layout-edit"]')?.disabled ?? null,
        }));
        assert(max.monaco === true && max.viewer === true && max.layoutDisabled === false, 'split view / layout readiness not restored: ' + JSON.stringify(max));
        await page.screenshot({ path: path.join(V03_SHOTS, '23-view-controls.png') });
      });
      await check('V0.3 badges & locale: zh/en layout labels, candidate vs official vs stale states', async () => {
        await enterLayout(page);
        await selectLayoutObject(page, 'fig:label:fig:single');
        const zh = await page.evaluate(() => ({
          layoutLabel: document.querySelector('[data-testid="editor-layout-edit"]')?.innerText?.trim() || '',
          layoutPressed: document.querySelector('[data-testid="editor-layout-edit"]')?.getAttribute('aria-pressed'),
          inspectorAria: document.querySelector('[data-testid="layout-inspector"]')?.getAttribute('aria-label') || '',
          objectText: document.querySelector('[data-testid="layout-object-list"] [data-object-id="fig:label:fig:single"]')?.innerText || '',
          trialText: document.querySelector('[data-testid="layout-trial"]')?.innerText?.trim() || '',
          aiCollapsed: !document.querySelector('[data-testid="ai-panel"]'),
        }));
        assertIncludes(zh.layoutLabel, '退出排版', 'zh active layout label');
        assert(zh.layoutPressed === 'true', 'layout button not pressed');
        assertIncludes(zh.inspectorAria, '排版检查器', 'zh inspector aria-label');
        assertIncludes(zh.objectText, '图', 'zh object list type label');
        assertIncludes(zh.trialText, '试编译并验证', 'zh trial button label');
        assert(zh.aiCollapsed, 'AI panel should auto-collapse when entering layout');
        await page.getByTestId('editor-maximize-pdf').click();
        await page.waitForTimeout(700);
        const maxInLayout = await page.evaluate(() => ({
          inspector: !!document.querySelector('[data-testid="layout-inspector"]'),
          viewer: !!document.querySelector('[data-testid="real-pdf-viewer"]'),
          monaco: !!document.querySelector('.monaco-editor'),
        }));
        assert(maxInLayout.inspector === true && maxInLayout.viewer === true && maxInLayout.monaco === false, 'maximize PDF should keep inspector and preview: ' + JSON.stringify(maxInLayout));
        await page.getByTestId('editor-maximize-restore').click();
        await page.waitForTimeout(700);
        await page.getByTestId('layout-width-preset-62').click();
        await page.waitForTimeout(500);
        const trial = await runLayoutTrial(page);
        assert(trial.validationStatus === 'satisfied', 'fig-single trial should be satisfied: ' + trial.validationStatus + ' (' + trial.summary + ')');
        const cand = await page.evaluate(() => ({
          candidateBadge: !!document.querySelector('[data-testid="pdf-candidate-badge"]'),
          pdfKind: document.querySelector('[data-testid="pdf-preview"]')?.getAttribute('data-pdf-kind'),
          banner: document.querySelector('[data-testid="layout-candidate-banner"]')?.innerText || '',
          trialStatus: document.querySelector('[data-testid="layout-trial-status"]')?.innerText || '',
          applyText: document.querySelector('[data-testid="layout-apply"]')?.innerText?.trim() || '',
          realBadge: !!document.querySelector('[data-testid="pdf-real-badge"]'),
        }));
        assert(cand.candidateBadge === true && cand.pdfKind === 'candidate', 'candidate badge/attr missing');
        assertIncludes(cand.banner, '候选 PDF', 'zh candidate banner');
        assertIncludes(cand.trialStatus, '满足意图', 'zh validation status');
        assertIncludes(cand.applyText, '应用修改', 'zh apply label');
        assert(cand.realBadge === true, 'real badge should stay alongside candidate badge');
        await page.screenshot({ path: path.join(V03_SHOTS, '24-candidate-zh.png') });
        await page.getByTestId('layout-discard').click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="layout-trial-panel"]'), null, { timeout: 15000 });
        await page.waitForTimeout(1200);
        const official = await readEditorState(page);
        assert(official.candidateBadge === false, 'candidate badge should clear after discard');
        assert(official.pdfKind === 'real', 'pdf kind should return to real after discard');
        assert(official.realBadge === true, 'official real badge missing');
        assert(official.layoutPressed === 'true' && official.inspector === true, 'layout/inspector should stay after discard');
        await page.locator('.monaco-editor').click();
        await page.keyboard.press('Control+End');
        await page.keyboard.type('\n% V03-E2E-STALE-EDIT\n');
        await page.waitForFunction(() => { const b = document.querySelector('[data-testid="editor-layout-edit"]'); return b && b.disabled; }, null, { timeout: 15000 });
        await page.waitForTimeout(1200);
        const stale = await readEditorState(page);
        assert(stale.layoutPressed === 'false', 'layout should exit when source goes stale');
        assert(stale.layoutDisabled === true, 'layout button should be disabled while stale');
        assert(stale.inspector === false, 'inspector should close on stale');
        assert(stale.staleBanner || stale.mapBanner, 'stale indicator missing (pdf-stale-banner / layout-map-status)');
        assert(/过期|stale/i.test((stale.staleBanner || '') + ' ' + (stale.mapBanner || '')), 'stale text not found: ' + JSON.stringify({ staleBanner: stale.staleBanner, mapBanner: stale.mapBanner }));
        await page.screenshot({ path: path.join(V03_SHOTS, '25-stale-zh.png') });
        await page.getByTestId('activity-settings').click();
        await page.getByTestId('settings-workspace').waitFor({ timeout: 10000 });
        await page.waitForTimeout(500);
        await page.getByTestId('settings-locale-en').click();
        await page.waitForTimeout(700);
        await gotoEditor(page);
        await compileForLayout(page, { trust: false });
        const enInactive = await page.evaluate(() => ({
          label: document.querySelector('[data-testid="editor-layout-edit"]')?.innerText?.trim() || '',
          pressed: document.querySelector('[data-testid="editor-layout-edit"]')?.getAttribute('aria-pressed'),
        }));
        assert(enInactive.label === 'Layout edit', 'EN inactive layout label: ' + enInactive.label);
        await enterLayout(page);
        await selectLayoutObject(page, 'fig:label:fig:single');
        const en = await page.evaluate(() => ({
          layoutLabel: document.querySelector('[data-testid="editor-layout-edit"]')?.innerText?.trim() || '',
          inspectorAria: document.querySelector('[data-testid="layout-inspector"]')?.getAttribute('aria-label') || '',
          objectText: document.querySelector('[data-testid="layout-object-list"] [data-object-id="fig:label:fig:single"]')?.innerText || '',
          trialText: document.querySelector('[data-testid="layout-trial"]')?.innerText?.trim() || '',
        }));
        assertIncludes(en.layoutLabel, 'Exit layout', 'EN active layout label');
        assertIncludes(en.inspectorAria, 'Layout inspector', 'EN inspector aria-label');
        assertIncludes(en.objectText, 'Figure', 'EN object list type label');
        assertIncludes(en.trialText, 'Trial compile & validate', 'EN trial button label');
        await page.screenshot({ path: path.join(V03_SHOTS, '26-layout-en.png') });
        await page.getByTestId('editor-layout-edit').click();
        await page.waitForTimeout(700);
      });
      await check('V0.3 view/badges: no console errors across view controls, badges and locale', async () => {
        assert(errors.length === 0, 'console errors: ' + errors.slice(0, 5).join(' || '));
      });
    } finally {
      await browserCtx.close().catch(() => undefined);
    }
  });
}
