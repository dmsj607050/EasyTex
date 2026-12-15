import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT,
  REPO_DATA_DIR,
  startIsolatedStack,
  snapshotDir,
  finalizeIsolation,
  summarizeSnapshot,
  formatIsolationReport,
  formatDuration,
  isKeepEnabled,
} from './e2e-stack.mjs';

process.chdir(ROOT);
const SHOTS = path.join(ROOT, 'shots', 'e2e');
fs.mkdirSync(SHOTS, { recursive: true });

/** Base URL of the app under test; set by the runner before any suite runs. */
let BASE = '';
let browser = null;
/** Isolated stack (when running isolated); exposes dataDir to suites that assert on-disk hygiene. */
let activeStack = null;
const results = { passed: 0, failed: 0, failures: [], startedAt: new Date().toISOString() };
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function assertIncludes(text, needle, label) { if (!String(text).includes(needle)) throw new Error((label || 'text') + ' missing "' + needle + '" (got: ' + String(text).slice(0, 140).replace(/\n/g, ' | ') + ')'); }
async function check(name, fn) {
  try { await fn(); results.passed += 1; console.log('  PASS  ' + name); }
  catch (err) { results.failed += 1; results.failures.push({ name, message: String(err.message || err) }); console.log('  FAIL  ' + name + ' — ' + String(err.message || err).split('\n')[0].slice(0, 220)); }
}
async function freshContext(browser, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text().slice(0, 220)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message.slice(0, 220)));
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(1400);
  return { ctx, page, errors };
}
async function readStore(page, key) { return page.evaluate((k) => { const raw = localStorage.getItem(k); return raw ? JSON.parse(raw).state : null; }, key); }
async function goModule(page, mod, testid, wait = 1500) {
  await page.getByTestId('activity-' + mod).click();
  await page.getByTestId(testid).waitFor({ timeout: 10000 });
  await page.waitForTimeout(wait);
  await page.mouse.move(780, 500);
  await page.waitForTimeout(220);
}

/** Reset the demo dataset + local project files + build cache through Settings UI. */
async function resetDemoViaSettings(page) {
  await page.getByTestId('activity-settings').click();
  await page.getByTestId('settings-workspace').waitFor({ timeout: 10000 });
  await page.waitForTimeout(700);
  await page.getByTestId('settings-nav-storage').click();
  await page.waitForTimeout(500);
  await page.getByTestId('settings-reset-demo').click();
  await page.getByTestId('settings-reset-demo-confirm').waitFor({ timeout: 4000 });
  await page.getByTestId('settings-reset-demo-confirm').click();
  await page.getByTestId('dashboard').waitFor({ timeout: 8000 });
  // Allow filesystem purge + seed re-import (PDF assets fetch) to finish.
  await page.waitForTimeout(3500);
  await page.mouse.move(780, 500);
  await page.waitForTimeout(250);
}

/** Read local service data through the app's own authenticated session. */
async function serviceJson(page, path, init = {}) {
  return page.evaluate(async ({ p, i }) => {
    const authRes = await fetch('/api/auth', { method: 'POST' });
    const auth = await authRes.json();
    const res = await fetch(p, { ...i, headers: { 'X-EasyTex-Token': auth.token, ...(i.headers || {}) } });
    const text = await res.text();
    try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
  }, { p: path, i: init });
}
const MODULES = [
  ['dashboard', 'dashboard'],
  ['editor', 'editor-workspace'],
  ['literature', 'literature-workspace'],
  ['experiment', 'experiment-workspace'],
  ['figure', 'figure-workspace'],
  ['venue', 'venue-workspace'],
  ['review', 'review-workspace'],
  ['settings', 'settings-workspace'],
];

async function runSuites() {
browser = await chromium.launch({ channel: 'msedge', headless: true });
const onlyV03 = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_V03_ONLY || '').trim().toLowerCase());
const skipV03 = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_SKIP_V03 || '').trim().toLowerCase());
const onlyV04 = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_V04_ONLY || '').trim().toLowerCase());
const skipV04 = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_SKIP_V04 || '').trim().toLowerCase());
results.suites = {};
if (!onlyV03 && !onlyV04) {

/* ============================ SUITE 1 — Shell, nav, panels ============================ */
console.log('\n[1/8] Shell, navigation, panels, theme & language');
{
  const { ctx, page, errors } = await freshContext(browser);
  // Start from a pristine seed project on disk (files + build cache).
  await resetDemoViaSettings(page);
  await page.getByTestId('activity-dashboard').click();
  await page.getByTestId('dashboard').waitFor({ timeout: 8000 });
  await page.waitForTimeout(900);
  await check('app shell renders with all regions', async () => {
    await page.getByTestId('menu-bar').waitFor();
    await page.getByTestId('activity-bar').waitFor();
    await page.getByTestId('sidebar').waitFor();
    await page.getByTestId('ai-panel').waitFor();
    await page.getByTestId('status-bar').waitFor();
    await page.getByTestId('dashboard').waitFor();
    assert((await page.title()).includes('EasyTex'), 'title');
    for (const [mod] of MODULES) assert(await page.getByTestId('activity-' + mod).count() === 1, 'missing activity ' + mod);
  });
  await check('example project GeoAnchor is loaded by default', async () => {
    assertIncludes(await page.getByTestId('project-switcher').innerText(), 'GeoAnchor', 'project switcher');
    assertIncludes(await page.getByTestId('dashboard').innerText(), 'GeoAnchor', 'dashboard');
    assertIncludes(await page.getByTestId('dashboard').innerText(), 'CVPR 2027', 'dashboard target venue');
  });
  await page.mouse.move(780, 500);
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOTS, 'dashboard.png') });
  await check('dashboard search filters and clears', async () => {
    await page.getByTestId('dashboard-search').fill('Reviewer');
    await page.waitForTimeout(700);
    const summary = await page.getByTestId('dashboard-search-summary').innerText();
    assert(/匹配|match/i.test(summary), 'search summary not shown: ' + summary);
    const body = await page.getByTestId('dashboard').innerText();
    assertIncludes(body, 'Reviewer', 'filtered dashboard');
    await page.getByTestId('dashboard-search-clear').click();
    await page.waitForTimeout(550);
    assert((await page.getByTestId('dashboard-search').inputValue()) === '', 'search not cleared');
    await page.mouse.move(780, 500);
    await page.waitForTimeout(300);
  });
  await check('dashboard quick-add task works and persists', async () => {
    await page.getByTestId('dashboard-add-task').click();
    await page.waitForTimeout(350);
    const input = page.locator('[data-testid="dashboard-tasks"] input[type="text"]').last();
    await input.fill('E2E 首页新增任务');
    await input.press('Enter');
    await page.waitForTimeout(900);
    assertIncludes(await page.getByTestId('dashboard-tasks').innerText(), 'E2E 首页新增任务', 'task panel');
    const store = await readStore(page, 'eastex.project.v1');
    assert(store.tasks.some((t) => t.title === 'E2E 首页新增任务'), 'task not in store');
  });
  await check('AI quick action produces grounded response + copy action', async () => {
    await page.getByTestId('ai-quick-tableCaption').click();
    await page.waitForTimeout(2200);
    const messages = await page.getByTestId('ai-messages').innerText();
    assertIncludes(messages, 'Smart Table', 'ai reply');
    assert((await page.locator('[data-testid^="ai-action-"]').count()) > 0, 'no AI action buttons');
    const copyBtn = page.locator('[data-testid="ai-action-copy-caption"]');
    if (await copyBtn.count()) {
      await copyBtn.click();
      await page.waitForTimeout(600);
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      assertIncludes(clip, 'Zero-shot semantic segmentation', 'clipboard caption');
    }
    await page.getByTestId('ai-clear').click();
    await page.waitForTimeout(500);
    assert((await page.getByTestId('ai-messages').innerText()).includes('AI 研究助手') || (await page.getByTestId('ai-welcome').count()) > 0, 'chat not cleared');
  });
  await check('command palette opens, searches and navigates', async () => {
    await page.keyboard.press('Control+K');
    await page.getByTestId('command-palette').waitFor({ timeout: 3000 });
    await page.getByTestId('palette-input').fill('settings');
    await page.waitForTimeout(350);
    await page.keyboard.press('Enter');
    await page.getByTestId('settings-workspace').waitFor({ timeout: 5000 });
    await page.waitForTimeout(700);
  });
  await check('Research menu opens Terminology bank on first lazy mount', async () => {
    await page.getByTestId('menu-research').click();
    await page.waitForTimeout(250);
    await page.getByTestId('menuitem-res-terms').click();
    await page.getByTestId('literature-workspace').waitFor({ timeout: 7000 });
    await page.waitForTimeout(800);
    assert((await page.getByTestId('lit-tab-terms').getAttribute('aria-selected')) === 'true', 'terms tab not selected');
    await page.getByTestId('term-table').waitFor({ timeout: 4000 });
  });
  await check('all eight primary modules navigate and render', async () => {
    for (const [mod, testid] of MODULES) {
      await goModule(page, mod, testid, mod === 'editor' ? 3200 : 1000);
      assert(await page.getByTestId(testid).isVisible(), mod + ' not visible');
    }
  });
  await check('sidebar & AI panels collapse, expand and resize', async () => {
    await goModule(page, 'dashboard', 'dashboard', 800);
    const before = await page.getByTestId('sidebar').evaluate((el) => el.getBoundingClientRect().width);
    const sh = await page.getByTestId('resizer-sidebar').boundingBox();
    await page.mouse.move(sh.x + 2, sh.y + 300); await page.mouse.down(); await page.mouse.move(sh.x + 52, sh.y + 300, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(400);
    const after = await page.getByTestId('sidebar').evaluate((el) => el.getBoundingClientRect().width);
    assert(after > before + 25, 'sidebar resize failed: ' + before + ' -> ' + after);
    const aiBefore = await page.getByTestId('ai-panel').evaluate((el) => el.getBoundingClientRect().width);
    const ah = await page.getByTestId('resizer-ai').boundingBox();
    await page.mouse.move(ah.x + 2, ah.y + 300); await page.mouse.down(); await page.mouse.move(ah.x - 38, ah.y + 300, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(400);
    const aiAfter = await page.getByTestId('ai-panel').evaluate((el) => el.getBoundingClientRect().width);
    assert(aiAfter > aiBefore + 20, 'AI resize failed: ' + aiBefore + ' -> ' + aiAfter);
    await page.getByTestId('sidebar-collapse').click();
    await page.waitForTimeout(450);
    assert((await page.getByTestId('sidebar').count()) === 0, 'sidebar did not collapse');
    await page.getByTestId('status-sidebar-toggle').click();
    await page.waitForTimeout(450);
    await page.getByTestId('sidebar').waitFor({ timeout: 3000 });
    await page.getByTestId('ai-collapse').click();
    await page.waitForTimeout(450);
    assert((await page.getByTestId('ai-panel').count()) === 0, 'AI panel did not collapse');
    await page.getByTestId('ai-rail-open').click();
    await page.waitForTimeout(500);
    await page.getByTestId('ai-panel').waitFor({ timeout: 3000 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, 'dashboard-resized.png') });
  });
  await check('theme toggle works and persists after reload', async () => {
    await page.getByTestId('theme-toggle').click();
    await page.waitForTimeout(500);
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'theme not light');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'theme not persisted');
    await page.getByTestId('theme-toggle').click();
    await page.waitForTimeout(450);
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'theme not dark');
  });
  await check('language toggle switches UI to English and back', async () => {
    await page.getByTestId('status-locale').click();
    await page.waitForTimeout(700);
    assert((await page.evaluate(() => document.documentElement.lang)) === 'en', 'html lang not en');
    assertIncludes(await page.getByTestId('menu-bar').innerText(), 'File', 'menu bar');
    assert(/research home/i.test(await page.getByTestId('dashboard').innerText()), 'dashboard EN heading missing');
    await page.getByTestId('status-locale').click();
    await page.waitForTimeout(700);
    assert((await page.evaluate(() => document.documentElement.lang)) === 'zh-CN', 'html lang not zh');
    assertIncludes(await page.getByTestId('menu-bar').innerText(), '文件', 'menu bar zh');
  });
  await check('project switching updates project-scoped modules', async () => {
    await page.getByTestId('project-switcher').click();
    await page.waitForTimeout(300);
    await page.getByTestId('project-option-proj-lumina').click();
    await page.waitForTimeout(900);
    assertIncludes(await page.getByTestId('project-switcher').innerText(), 'LumiNet', 'switcher');
    await goModule(page, 'literature', 'literature-workspace', 1300);
    assertIncludes(await page.getByTestId('lit-project-chip').innerText(), 'LumiNet', 'literature project chip');
    await page.getByTestId('project-switcher').click();
    await page.waitForTimeout(300);
    await page.getByTestId('project-option-proj-geoanchor').click();
    await page.waitForTimeout(900);
    assertIncludes(await page.getByTestId('project-switcher').innerText(), 'GeoAnchor', 'switcher back');
  });
  await check('no console errors during shell suite', async () => {
    assert(errors.length === 0, errors.slice(0, 4).join(' || '));
  });
  await ctx.close();
}

/* ============================ SUITE 2 — Project operations ============================ */
console.log('\n[2/8] Project creation, templates, import');
{
  const a = await freshContext(browser);
  await check('new project dialog creates project and opens editor', async () => {
    await a.page.getByTestId('dashboard-new-project').click();
    await a.page.waitForTimeout(450);
    await a.page.getByTestId('new-project-name').fill('E2E Vision Lab');
    await a.page.getByTestId('new-project-title').fill('E2E Test: Semantic Routing for Compact Vision Models');
    await a.page.getByTestId('new-project-venue').selectOption('conf-cvpr');
    await a.page.getByTestId('new-project-template-ieee').click();
    await a.page.screenshot({ path: path.join(SHOTS, 'new-project-dialog.png') });
    await a.page.locator('button[form="new-project-form"]').click();
    await a.page.getByTestId('editor-workspace').waitFor({ timeout: 8000 });
    await a.page.waitForTimeout(2800);
    assertIncludes(await a.page.getByTestId('project-switcher').innerText(), 'E2E Vision Lab', 'switcher');
    assert((await a.page.locator('.monaco-editor').count()) > 0, 'Monaco not loaded for new project');
    const store = await readStore(a.page, 'eastex.project.v1');
    assert(store.projects.length === 4, 'project not saved');
    await a.page.reload({ waitUntil: 'networkidle' });
    await a.page.waitForTimeout(2400);
    assertIncludes(await a.page.getByTestId('project-switcher').innerText(), 'E2E Vision Lab', 'switcher after reload');
  });
  await check('no console errors during project creation', async () => assert(a.errors.length === 0, a.errors.slice(0, 3).join(' || ')));
  await a.ctx.close();

  const b = await freshContext(browser);
  await check('templates dialog creates project from template', async () => {
    await b.page.getByTestId('dashboard-templates').click();
    await b.page.waitForTimeout(550);
    await b.page.getByTestId('template-card-neurips').click();
    await b.page.waitForTimeout(350);
    await b.page.getByTestId('template-project-name').fill('E2E Template Project');
    await b.page.getByTestId('template-paper-title').fill('A Template Generated Paper');
    await b.page.screenshot({ path: path.join(SHOTS, 'templates-dialog.png') });
    await b.page.getByTestId('template-create').click();
    await b.page.getByTestId('editor-workspace').waitFor({ timeout: 8000 });
    await b.page.waitForTimeout(2600);
    assertIncludes(await b.page.getByTestId('project-switcher').innerText(), 'E2E Template Project', 'switcher');
    const store = await readStore(b.page, 'eastex.project.v1');
    const proj = store.projects.find((p) => p.name === 'E2E Template Project');
    assert(proj && proj.template === 'neurips', 'template not stored');
  });
  await check('no console errors during templates flow', async () => assert(b.errors.length === 0, b.errors.slice(0, 3).join(' || ')));
  await b.ctx.close();

  const c = await freshContext(browser);
  await check('import LaTeX via paste creates project and extracts title', async () => {
    await c.page.getByTestId('menu-file').click();
    await c.page.waitForTimeout(250);
    await c.page.getByTestId('menuitem-import').click();
    await c.page.waitForTimeout(500);
    await c.page.getByTestId('import-project-name').fill('E2E Imported Paper');
    await c.page.getByRole('button', { name: /粘贴源码|Paste source/ }).click();
    await c.page.waitForTimeout(300);
    const tex = '\\documentclass{article}\n\\title{Imported E2E Manuscript}\n\\begin{document}\n\\maketitle\n\\section{Intro}\nHello from import.\n\\end{document}';
    await c.page.getByTestId('import-paste-textarea').fill(tex);
    await c.page.screenshot({ path: path.join(SHOTS, 'import-dialog.png') });
    await c.page.getByTestId('import-submit').click();
    await c.page.getByTestId('editor-workspace').waitFor({ timeout: 8000 });
    await c.page.waitForTimeout(2600);
    assertIncludes(await c.page.getByTestId('project-switcher').innerText(), 'E2E Imported Paper', 'switcher');
    const store = await readStore(c.page, 'eastex.project.v1');
    const proj = store.projects.find((p) => p.name === 'E2E Imported Paper');
    assert(proj && proj.title === 'Imported E2E Manuscript', 'title not extracted: ' + (proj && proj.title));
    const mainDoc = store.documents.find((d) => d.projectId === proj.id && d.path === 'main.tex');
    assert(mainDoc && mainDoc.content.includes('Hello from import.'), 'pasted content missing');
  });
  await check('no console errors during import flow', async () => assert(c.errors.length === 0, c.errors.slice(0, 3).join(' || ')));
  await c.ctx.close();
}

/* ============================ SUITE 3 — Editor & Smart Table ============================ */
console.log('\n[3/8] Editor: Monaco, find, formula, compile, preview, Smart Table, layout, visual');
{
  const { ctx, page, errors } = await freshContext(browser);
  await goModule(page, 'editor', 'editor-workspace', 0);
  await page.locator('.monaco-editor').waitFor({ timeout: 12000 });
  await page.waitForTimeout(3000);
  await page.mouse.move(780, 500);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'editor-split.png') });
  await check('demo PDF preview is clearly labelled', async () => {
    const previewText = await page.getByTestId('pdf-preview').innerText();
    assert(/DEMO|演示/.test(previewText), 'no demo marker');
    assert(/非真实|Not a real/.test(previewText), 'no real-compile disclaimer');
    assert((await page.getByTestId('pdf-demo-badge').count()) > 0, 'demo badge missing');
    assert((await page.locator('.monaco-editor').count()) > 0, 'Monaco missing');
  });
  await check('Monaco source editing persists to store', async () => {
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n% E2E_MARKER');
    await page.waitForTimeout(900);
    const store = await readStore(page, 'eastex.project.v1');
    assertIncludes(store.documents.find((d) => d.id === 'doc-geo-main').content, 'E2E_MARKER', 'main.tex');
  });
  await check('find & replace all updates source', async () => {
    await page.getByTestId('editor-find').click();
    await page.waitForTimeout(350);
    await page.getByTestId('find-input').fill('E2E_MARKER');
    await page.waitForTimeout(300);
    assertIncludes(await page.getByTestId('find-count').innerText(), '1', 'find count');
    await page.getByTestId('find-replace-input').fill('E2E_REPLACED');
    await page.getByTestId('find-replace-all').click();
    await page.waitForTimeout(700);
    const store = await readStore(page, 'eastex.project.v1');
    assertIncludes(store.documents.find((d) => d.id === 'doc-geo-main').content, 'E2E_REPLACED', 'main.tex');
    await page.getByTestId('find-close').click();
    await page.waitForTimeout(250);
  });
  await check('formula editor inserts KaTeX/LaTeX at cursor', async () => {
    await page.getByTestId('editor-formula').click();
    await page.waitForTimeout(500);
    await page.getByTestId('formula-input').fill('E = mc^2');
    await page.waitForTimeout(350);
    await page.getByTestId('formula-insert').click();
    await page.waitForTimeout(900);
    const store = await readStore(page, 'eastex.project.v1');
    assertIncludes(store.documents.find((d) => d.id === 'doc-geo-main').content, 'E = mc^2', 'main.tex');
  });
  await check('bilingual modal opens with drafts and term hints', async () => {
    await page.getByTestId('editor-bilingual').click();
    await page.waitForTimeout(500);
    await page.getByTestId('bilingual-modal').waitFor({ timeout: 4000 });
    assert((await page.getByTestId('bilingual-zh-input').inputValue()).trim().length > 10, 'empty zh draft');
    assert((await page.getByTestId('bilingual-en-input').inputValue()).trim().length > 10, 'empty en source');
    await page.screenshot({ path: path.join(SHOTS, 'editor-bilingual.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  });
  await check('real local compile streams logs and renders PDF.js preview', async () => {
    await page.getByTestId('compile-button').click();
    await page.getByTestId('compile-log-panel').waitFor({ timeout: 5000 });
    // Logs must stream while the build is still running.
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="compile-log-row"]').length >= 3, null, { timeout: 15000 });
    const midStatus = await page.getByTestId('status-compile').getAttribute('data-status');
    const midLog = await page.getByTestId('compile-log-content').innerText();
    assert(midLog.includes('[EasyTex]') || /Pass 1\/3/.test(midLog), 'logs did not stream during compile');
    await page.waitForFunction(() => { const el = document.querySelector('[data-testid="status-compile"]'); return el && ['success', 'warning'].includes(el.getAttribute('data-status') || ''); }, null, { timeout: 45000 });
    const finalStatus = await page.getByTestId('status-compile').getAttribute('data-status');
    assert(['success', 'warning'].includes(finalStatus), 'unexpected compile status ' + finalStatus);
    assert((await page.getByTestId('status-compile').getAttribute('data-source')) === 'local', 'compile source is not local');
    const log = await page.getByTestId('compile-log-content').innerText();
    for (const needle of ['[EasyTex] Pass 1/3', 'Output written on', 'Build finished']) assertIncludes(log, needle, 'real build log');
    assert((await page.getByTestId('compile-real-badge').count()) > 0, 'real build badge missing');
    assert((await page.getByTestId('compile-demo-badge').count()) === 0, 'demo badge shown for real build');
    await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 15000 });
    await page.waitForTimeout(3000);
    assert((await page.getByTestId('pdf-preview').getAttribute('data-pdf-mode')) === 'real', 'preview did not switch to real PDF');
    assert((await page.getByTestId('pdf-demo-badge').count()) === 0, 'demo badge still present in real mode');
    assert((await page.locator('.rp-text-layer span').count()) > 20, 'PDF text layer missing');
    console.log('    streamed while compiling:', midStatus, '| final:', finalStatus, '| mode: real');
    await page.mouse.move(720, 430);
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOTS, 'editor-real-compiled.png') });
  });
  await check('PDF.js page navigation, zoom, fit, search and text selection', async () => {
    // Native text selection on page 1 (do this before scrolling/search so page 1 is visible).
    const pageEl = page.locator('.rp-page').first();
    await pageEl.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    const spans = pageEl.locator('.rp-text-layer span');
    assert((await spans.count()) > 20, 'not enough selectable text spans');
    const vp = page.viewportSize();
    const boxes = [];
    for (let i = 0; i < Math.min(90, await spans.count()) && boxes.length < 2; i += 1) {
      const b = await spans.nth(i).boundingBox();
      if (b && b.width > 24 && b.height > 5 && b.y > 90 && b.y < vp.height - 150) boxes.push(b);
    }
    assert(boxes.length === 2, 'no visible selectable spans on page 1');
    const b1 = boxes[0];
    const b2 = boxes[1];
    await page.mouse.move(b1.x + 3, b1.y + b1.height / 2);
    await page.mouse.down();
    await page.mouse.move(b1.x + Math.min(b1.width - 3, 90), b1.y + b1.height / 2, { steps: 6 });
    await page.mouse.move(b2.x + Math.min(b2.width - 3, 90), b2.y + b2.height / 2, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
    assert(selected.trim().length >= 4, 'text selection empty: ' + JSON.stringify(selected));
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    // Page navigation and zoom.
    const before = await page.getByTestId('pdf-page-indicator').innerText();
    await page.getByTestId('pdf-page-next').click();
    await page.waitForTimeout(900);
    const after = await page.getByTestId('pdf-page-indicator').innerText();
    assert(before !== after, 'page indicator unchanged');
    const zoomBefore = await page.getByTestId('pdf-zoom-value').innerText();
    await page.getByTestId('pdf-zoom-in').click();
    await page.waitForTimeout(500);
    const zoomAfter = await page.getByTestId('pdf-zoom-value').innerText();
    assert(zoomBefore !== zoomAfter, 'zoom did not change: ' + zoomBefore + ' -> ' + zoomAfter);
    await page.getByTestId('pdf-zoom-out').click();
    await page.waitForTimeout(400);
    // Fit modes (build dock is open, so fit-page is height-constrained).
    const widthOf = () => page.locator('.rp-page').first().evaluate((el) => Math.round(el.getBoundingClientRect().width));
    await page.getByTestId('pdf-fit-width').click();
    await page.waitForTimeout(700);
    const fitWidthPx = await widthOf();
    assert((await page.getByTestId('pdf-fit-width').getAttribute('aria-pressed')) === 'true', 'fit-width not active');
    await page.getByTestId('pdf-fit-page').click();
    await page.waitForTimeout(900);
    const fitPagePx = await widthOf();
    assert((await page.getByTestId('pdf-fit-page').getAttribute('aria-pressed')) === 'true', 'fit-page not active');
    assert(fitPagePx <= fitWidthPx + 1, 'fit-page wider than fit-width');
    await page.getByTestId('pdf-fit-width').click();
    await page.waitForTimeout(700);
    // Search across all pages.
    await page.getByTestId('pdf-search-toggle').click();
    await page.getByTestId('pdf-search-input').waitFor({ timeout: 3000 });
    await page.getByTestId('pdf-search-input').fill('GeoAnchor');
    await page.waitForTimeout(1400);
    const countText = await page.getByTestId('pdf-search-count').innerText();
    assert(/\d+\s*\/\s*\d+/.test(countText), 'search count invalid: ' + countText);
    assert((await page.locator('.rp-search-hl').count()) > 0, 'no search highlights');
    await page.getByTestId('pdf-search-next').click();
    await page.waitForTimeout(500);
    await page.getByTestId('pdf-search-close').click();
    await page.waitForTimeout(400);
    console.log('    fit-width px:', fitWidthPx, '| fit-page px:', fitPagePx, '| search:', countText.trim(), '| selection chars:', selected.trim().length);
  });
  await check('PDF download works', async () => {
    const dl = page.waitForEvent('download', { timeout: 10000 });
    await page.getByTestId('pdf-download').click();
    const file = await dl;
    assert(/\.pdf$/i.test(file.suggestedFilename()), 'download filename not pdf: ' + file.suggestedFilename());
    console.log('    downloaded:', file.suggestedFilename());
  });
  await check('SyncTeX forward and reverse jump between source and PDF', async () => {
    // Forward: place cursor at line 61 and jump to its typeset position.
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+g');
    await page.waitForTimeout(350);
    await page.keyboard.type('61');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(650);
    await page.getByTestId('editor-synctex-forward').click();
    await page.waitForTimeout(1800);
    const pageAfterForward = await page.getByTestId('pdf-page-indicator').innerText();
    assert(!/第\s*1\s*\//.test(pageAfterForward), 'forward SyncTeX stayed on page 1: ' + pageAfterForward);
    assert((await page.getByTestId('pdf-sync-highlight').count()) > 0, 'SyncTeX highlight missing');
    await page.getByTestId('pdf-page-prev').click();
    await page.waitForTimeout(900);
    // Reverse: Ctrl+click the word "Introduction" on page 1.
    const intro = page.locator('.rp-page').first().locator('.rp-text-layer span').filter({ hasText: 'Introduction' }).first();
    await intro.waitFor({ timeout: 4000 });
    const box = await intro.boundingBox();
    assert(box, 'Introduction span not visible');
    await page.keyboard.down('Control');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.up('Control');
    await page.waitForTimeout(1600);
    const status = await page.getByTestId('status-bar').innerText();
    assertIncludes(status, 'main.tex', 'reverse sync file');
    assert(/行\s*23|Ln\s*23/.test(status), 'reverse SyncTeX did not jump to line 23: ' + status.replace(/\n/g, ' '));
    console.log('    forward page:', pageAfterForward.trim(), '| reverse line: 23');
    await page.mouse.move(720, 430);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, 'editor-synctex.png') });
  });
  await check('Smart Table generates correct LaTeX and highlights best/second-best', async () => {
    await page.getByTestId('editor-table').click();
    await page.getByTestId('smart-table').waitFor({ timeout: 5000 });
    await page.waitForTimeout(600);
    await page.mouse.move(780, 500);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, 'smart-table.png') });
    const code = await page.getByTestId('st-code').innerText();
    for (const needle of ['\\begin{table*}', '\\toprule', '\\midrule', '\\bottomrule', 'mIoU (\\%) $\\uparrow$', 'Params (M) $\\downarrow$', '\\textbf{52.3}', '\\underline{48.6}', '\\label{tab:main-results}', '\\end{table*}']) assertIncludes(code, needle, 'generated LaTeX');
    const previewText = await page.getByTestId('st-preview').innerText();
    assertIncludes(previewText, 'GeoAnchor (ViT-L/14)', 'table preview');
  });
  await check('Smart Table cell edit, auto-bold, undo and redo', async () => {
    const cell = page.getByTestId('st-cell-row-4-miou');
    await cell.click(); await cell.fill('55.5'); await page.keyboard.press('Tab');
    await page.waitForTimeout(700);
    let code = await page.getByTestId('st-code').innerText();
    assertIncludes(code, '\\textbf{55.5}', 'updated best');
    assertIncludes(code, '\\underline{52.3}', 'new second-best');
    await page.getByTestId('st-undo').click();
    await page.waitForTimeout(500);
    code = await page.getByTestId('st-code').innerText();
    assert(!code.includes('55.5'), 'undo did not revert');
    await page.getByTestId('st-redo').click();
    await page.waitForTimeout(500);
    code = await page.getByTestId('st-code').innerText();
    assertIncludes(code, '55.5', 'redo');
  });
  await check('Smart Table toggles, placement, style, add/delete history', async () => {
    await page.getByTestId('st-auto-bold').click(); await page.waitForTimeout(450);
    let code = await page.getByTestId('st-code').innerText();
    assert(!code.includes('\\textbf{'), 'auto-bold off failed');
    await page.getByTestId('st-auto-bold').click(); await page.waitForTimeout(350);
    await page.getByTestId('st-second-best').click(); await page.waitForTimeout(450);
    code = await page.getByTestId('st-code').innerText();
    assert(!code.includes('\\underline{'), 'second-best off failed');
    await page.getByTestId('st-second-best').click(); await page.waitForTimeout(350);
    await page.getByTestId('st-placement-table').click(); await page.waitForTimeout(450);
    code = await page.getByTestId('st-code').innerText();
    assertIncludes(code, '\\begin{table}', 'single-column placement');
    await page.getByTestId('st-placement-table-star').click(); await page.waitForTimeout(350);
    await page.getByTestId('st-style-grid').click(); await page.waitForTimeout(450);
    code = await page.getByTestId('st-code').innerText();
    assert(!code.includes('\\toprule') && code.includes('\\hline'), 'grid style failed');
    await page.getByTestId('st-style-booktabs').click(); await page.waitForTimeout(350);
    const before = await page.locator('[data-testid^="st-cell-"]').count();
    await page.getByTestId('st-add-row').click(); await page.waitForTimeout(500);
    assert((await page.locator('[data-testid^="st-cell-"]').count()) > before, 'row not added');
    await page.getByTestId('st-undo').click(); await page.waitForTimeout(450);
    assert((await page.locator('[data-testid^="st-cell-"]').count()) === before, 'row undo failed');
  });
  await check('Smart Table copy LaTeX to clipboard', async () => {
    await page.getByTestId('st-copy').click();
    await page.waitForTimeout(600);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assertIncludes(clip, '\\begin{table*}', 'clipboard');
    assertIncludes(clip, '\\textbf{55.5}', 'clipboard edited cell');
  });
  await check('Smart Table inserts generated LaTeX into main.tex', async () => {
    await page.getByTestId('st-insert').click();
    await page.waitForTimeout(1800);
    await page.mouse.move(780, 450);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, 'editor-after-insert.png') });
    const store = await readStore(page, 'eastex.project.v1');
    const main = store.documents.find((d) => d.id === 'doc-geo-main').content;
    const mirror = store.documents.find((d) => d.id === 'doc-geo-table').content;
    assertIncludes(main, '% >>> EasyTex table:main-results', 'main markers');
    assertIncludes(main, '% <<< EasyTex table:main-results', 'main markers end');
    assertIncludes(main, '\\textbf{55.5}', 'inserted edited best');
    assertIncludes(main, '\\begin{table*}[t]', 'inserted environment');
    assertIncludes(mirror, '\\textbf{55.5}', 'mirror table file');
    assert(await page.getByTestId('source-editor').isVisible(), 'main source tab not active after insert');
  });
  await check('real compile reflects Smart Table edits with a single authoritative table', async () => {
    await page.getByTestId('compile-button').click();
    await page.waitForFunction(() => { const el = document.querySelector('[data-testid="status-compile"]'); return el && ['success', 'warning'].includes(el.getAttribute('data-status') || ''); }, null, { timeout: 45000 });
    await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 12000 });
    await page.waitForTimeout(3200);
    const pdfText = await page.getByTestId('real-pdf-viewer').innerText();
    assertIncludes(pdfText, '55.5', 'PDF extracted table value');
    assertIncludes(pdfText, '52.3', 'PDF extracted second-best value');
    assert((await page.getByTestId('pdf-stale-banner').count()) === 0, 'stale banner shown after successful compile');
    const store = await readStore(page, 'eastex.project.v1');
    const main = store.documents.find((d) => d.id === 'doc-geo-main').content;
    const mirror = store.documents.find((d) => d.id === 'doc-geo-table').content;
    assert((main.match(/\\begin\{table\*?\}/g) || []).length === 1, 'duplicate table environments in main.tex');
    assert((main.match(/% >>> EasyTex table:main-results/g) || []).length === 1, 'duplicate table marker blocks');
    assertIncludes(mirror, '\\textbf{55.5}', 'mirror snapshot');
    await page.mouse.move(720, 430);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, 'editor-table-real.png') });
  });
  await check('compile errors show diagnostics, jump to source, and keep a stale PDF', async () => {
    // Insert \badmacro before \end{document} using Find so the line is deterministic.
    await page.getByTestId('editor-find').click();
    await page.waitForTimeout(350);
    await page.getByTestId('find-input').fill('\\end{document}');
    await page.waitForTimeout(500);
    await page.getByTestId('find-next').click();
    await page.waitForTimeout(400);
    await page.getByTestId('find-close').click();
    await page.waitForTimeout(350);
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('\\badmacro\n');
    await page.waitForTimeout(1400);
    const storeBroken = await readStore(page, 'eastex.project.v1');
    assertIncludes(storeBroken.documents.find((d) => d.id === 'doc-geo-main').content, '\\badmacro', 'test error insertion');
    await page.getByTestId('compile-button').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="status-compile"]')?.getAttribute('data-status') === 'error', null, { timeout: 30000 });
    await page.waitForTimeout(800);
    assert((await page.getByTestId('compile-tab-problems').getAttribute('aria-selected')) === 'true', 'Problems tab not auto-selected on error');
    const rows = page.locator('[data-testid^="problem-row-"]');
    assert((await rows.count()) >= 1, 'no problem rows rendered');
    const firstRow = rows.first();
    const rowText = await firstRow.innerText();
    assertIncludes(rowText, 'Undefined control sequence', 'error row message');
    const locator = firstRow.getByTestId('problem-location');
    const locText = await locator.innerText();
    assert(/main\.tex:\d+/.test(locText), 'problem location missing: ' + locText);
    const errLine = Number(locText.match(/main\.tex:(\d+)/)[1]);
    await firstRow.click();
    await page.waitForTimeout(900);
    const statusAfterClick = await page.getByTestId('status-bar').innerText();
    assert(new RegExp('行\\s*' + errLine + '|Ln\\s*' + errLine).test(statusAfterClick), 'clicking problem did not jump to line ' + errLine + ': ' + statusAfterClick.replace(/\n/g, ' '));
    assert((await page.getByTestId('real-pdf-viewer').count()) > 0, 'previous PDF disappeared after failed compile');
    assert((await page.getByTestId('pdf-stale-banner').count()) > 0, 'stale PDF banner missing after failure');
    assert((await page.getByTestId('status-compile').getAttribute('data-stale')) === '1', 'status bar not marked stale');
    await page.mouse.move(720, 430);
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SHOTS, 'editor-error-stale.png') });
    // Undo the injected error and recompile successfully.
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(1300);
    const fixedStore = await readStore(page, 'eastex.project.v1');
    assert(!fixedStore.documents.find((d) => d.id === 'doc-geo-main').content.includes('\\badmacro'), 'undo did not remove bad macro');
    await page.getByTestId('compile-button').click();
    await page.waitForFunction(() => { const el = document.querySelector('[data-testid="status-compile"]'); return el && ['success', 'warning'].includes(el.getAttribute('data-status') || ''); }, null, { timeout: 45000 });
    await page.waitForTimeout(1400);
    assert((await page.getByTestId('pdf-stale-banner').count()) === 0, 'stale banner did not clear after recovery');
    assert((await page.getByTestId('status-compile').getAttribute('data-stale')) === '0', 'status bar still stale after recovery');
    console.log('    error mapped to main.tex:' + errLine + ' · stale PDF retained · recovered');
  });
  await check('Layout Studio updates intent, drag, and persists figure layout', async () => {
    await page.getByTestId('editor-layout').click();
    await page.getByTestId('layout-studio').waitFor({ timeout: 5000 });
    await page.waitForTimeout(700);
    await page.mouse.move(780, 500);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, 'layout-studio.png') });
    await page.getByTestId('layout-width-slider').fill('80');
    await page.waitForTimeout(600);
    let intent = await page.getByTestId('layout-intent-summary').innerText();
    assert(/80/.test(intent), 'width intent not updated: ' + intent);
    const block = page.getByTestId('layout-figure-block').first();
    const bb = await block.boundingBox();
    assert(bb, 'no figure block');
    await page.mouse.move(bb.x + bb.width / 2, bb.y + 12);
    await page.mouse.down();
    await page.mouse.move(bb.x + bb.width / 2 + 10, bb.y + 60, { steps: 8 });
    await page.waitForTimeout(300);
    const target = page.locator('[data-testid="layout-drop-middle-double-left"]');
    const tb = await target.boundingBox();
    if (tb) { await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 10 }); await page.waitForTimeout(250); }
    await page.mouse.up();
    await page.waitForTimeout(800);
    const intentAfter = await page.getByTestId('layout-intent-summary').innerText();
    assert(intentAfter !== intent, 'drag did not change layout intent');
    await page.getByTestId('layout-copy-latex').click();
    await page.waitForTimeout(500);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assertIncludes(clip, '\\begin{figure', 'layout clipboard');
    const store = await readStore(page, 'eastex.project.v1');
    const fig = store.figures.find((f) => f.id === 'fig-arch');
    assert(fig && fig.layout && fig.layout.widthPct === 80, 'figure layout not persisted');
    await page.mouse.move(780, 450);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, 'layout-studio-after.png') });
  });
  await check('Visual mode renders editable blocks and writes back to LaTeX', async () => {
    await page.getByTestId('sidebar-file-doc-geo-main').click();
    await page.waitForTimeout(800);
    await page.getByTestId('editor-mode-visual').click();
    await page.getByTestId('visual-editor').waitFor({ timeout: 5000 });
    await page.waitForTimeout(1000);
    await page.mouse.move(780, 500);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, 'editor-visual.png') });
    assert((await page.locator('[data-editable="true"]').count()) > 10, 'too few editable blocks');
    const first = page.locator('[data-editable="true"]').filter({ hasText: 'Remote sensing imagery' }).first();
    await first.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' VISUAL_E2E');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(1000);
    const store = await readStore(page, 'eastex.project.v1');
    assertIncludes(store.documents.find((d) => d.id === 'doc-geo-main').content, 'VISUAL_E2E', 'visual write-back');
    await page.getByTestId('editor-mode-split').click();
    await page.waitForTimeout(1600);
    assert(await page.getByTestId('source-editor').isVisible(), 'source editor missing in split mode');
    assert(await page.getByTestId('pdf-preview').isVisible(), 'pdf preview missing in split mode');
  });
  await check('no console errors during Editor suite', async () => assert(errors.length === 0, errors.slice(0, 4).join(' || ')));
  await ctx.close();
}

/* ============================ SUITE 4 — Module function ============================ */
console.log('\n[4/8] Literature, Experiment, Figure, Venue, Review, Settings');
{
  const { ctx, page, errors } = await freshContext(browser);
  await check('Literature search, notes save, citation copy and term add', async () => {
    await goModule(page, 'literature', 'literature-workspace', 1400);
    const before = await page.getByTestId('lit-result-count').innerText();
    await page.getByTestId('lit-search').fill('CLIP');
    await page.waitForTimeout(550);
    const after = await page.getByTestId('lit-result-count').innerText();
    assert(before !== after, 'literature search did not change result count');
    await page.getByTestId('lit-clear-filters').click();
    await page.waitForTimeout(500);
    await page.locator('[data-testid^="lit-item-"]').first().click();
    await page.getByTestId('lit-reader').waitFor({ timeout: 4000 });
    await page.waitForTimeout(400);
    await page.getByTestId('lit-reader-tab-notes').click();
    await page.waitForTimeout(500);
    const notes = page.getByTestId('lit-notes');
    await notes.fill('E2E_NOTE_MARKER: verify anchor alignment claim before camera-ready.');
    await notes.blur();
    await page.waitForTimeout(900);
    const store = await readStore(page, 'eastex.project.v1');
    assert(store.references.some((r) => r.notes.includes('E2E_NOTE_MARKER')), 'notes not persisted');
    await page.getByTestId('lit-reader-tab-bibtex').click();
    await page.waitForTimeout(400);
    await page.getByTestId('lit-copy-bibtex-tab').click();
    await page.waitForTimeout(500);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assertIncludes(clip, '@', 'clipboard bibtex');
    await page.getByTestId('lit-tab-terms').click();
    await page.waitForTimeout(500);
    await page.getByTestId('term-search').fill('anchor');
    await page.waitForTimeout(400);
    assertIncludes(await page.getByTestId('term-table').innerText(), 'semantic anchor', 'term search');
    await page.getByTestId('term-search').fill('');
    await page.waitForTimeout(300);
    await page.getByTestId('term-add').click();
    await page.waitForTimeout(400);
    await page.getByTestId('term-input-zh').fill('E2E 术语');
    await page.getByTestId('term-input-en').fill('e2e probe term');
    await page.getByTestId('term-input-abbr').fill('EPT');
    await page.getByTestId('term-input-source').fill('E2E Probe');
    await page.getByTestId('term-modal-submit').click();
    await page.waitForTimeout(700);
    assertIncludes(await page.getByTestId('term-table').innerText(), 'E2E 术语', 'new term');
  });
  await check('Experiment CSV import, compare and convert to Smart Table', async () => {
    await goModule(page, 'experiment', 'experiment-workspace', 1400);
    await page.getByTestId('exp-import-csv').click();
    await page.getByTestId('exp-csv-modal').waitFor({ timeout: 4000 });
    await page.getByTestId('exp-csv-sample').click();
    await page.waitForTimeout(600);
    assertIncludes(await page.getByTestId('exp-csv-preview').innerText(), '5', 'csv preview');
    await page.getByTestId('exp-csv-confirm').click();
    await page.waitForTimeout(1000);
    assertIncludes(await page.getByTestId('exp-detail').innerText(), 'GA-CSV-1301', 'imported experiment detail');
    await page.getByTestId('exp-tab-compare').click();
    await page.getByTestId('exp-compare').waitFor({ timeout: 5000 });
    await page.waitForTimeout(700);
    await page.mouse.move(780, 500);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, 'experiment-compare.png') });
    assertIncludes(await page.getByTestId('exp-compare-matrix').innerText(), 'GeoAnchor', 'compare matrix');
    await page.getByTestId('exp-compare-convert').click();
    await page.getByTestId('smart-table').waitFor({ timeout: 6000 });
    await page.waitForTimeout(700);
    const code = await page.getByTestId('st-code').innerText();
    assertIncludes(code, '\\begin{table', 'converted table code');
    assertIncludes(code, 'GeoAnchor CSV', 'converted rows');
  });
  await check('Figure chart editing, SVG/PNG/PDF export and new chart', async () => {
    await goModule(page, 'figure', 'figure-workspace', 1500);
    await page.getByTestId('figure-asset-fig-pareto').click();
    await page.waitForTimeout(700);
    await page.getByTestId('chart-type-bar').click();
    await page.waitForTimeout(700);
    const svgDl = page.waitForEvent('download', { timeout: 7000 });
    await page.getByTestId('chart-export-svg').click();
    const svgFile = await svgDl;
    assert(svgFile.suggestedFilename().endsWith('.svg'), 'svg download name');
    const pngDl = page.waitForEvent('download', { timeout: 9000 });
    await page.getByTestId('chart-export-png').click();
    const pngFile = await pngDl;
    assert(pngFile.suggestedFilename().endsWith('.png'), 'png download name');
    const pdfDl = page.waitForEvent('download', { timeout: 9000 });
    await page.getByTestId('chart-export-pdf').click();
    const pdfFile = await pdfDl;
    assert(pdfFile.suggestedFilename().endsWith('.pdf'), 'pdf download name');
    await page.getByTestId('figure-copy-latex').click();
    await page.waitForTimeout(450);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    assertIncludes(clip, 'figure', 'figure LaTeX');
    const beforeAssets = await page.locator('[data-testid^="figure-asset-fig-"]').count();
    await page.getByTestId('figure-new-chart').click();
    await page.getByTestId('figure-new-chart-modal').waitFor({ timeout: 3000 });
    await page.getByTestId('figure-new-line').click();
    await page.waitForTimeout(900);
    const afterAssets = await page.locator('[data-testid^="figure-asset-fig-"]').count();
    assert(afterAssets > beforeAssets, 'new chart not added to asset rail');
    await page.getByTestId('chart-type-multi').click();
    await page.waitForTimeout(800);
    await page.mouse.move(780, 500);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, 'figure-subplots.png') });
  });
  await check('Venue search, CCF filter, detail, calendar and targets', async () => {
    await goModule(page, 'venue', 'venue-workspace', 1400);
    await page.getByTestId('venue-search').fill('CVPR');
    await page.waitForTimeout(550);
    assertIncludes(await page.getByTestId('venue-result-count').innerText(), '1', 'venue search count');
    await page.getByTestId('venue-search').fill('');
    await page.waitForTimeout(400);
    await page.getByTestId('venue-ccf-filter').selectOption('A');
    await page.waitForTimeout(500);
    const countA = await page.getByTestId('venue-result-count').innerText();
    assert(/\d+/.test(countA), 'venue CCF count');
    await page.getByTestId('venue-filter-reset').click();
    await page.waitForTimeout(500);
    await page.getByTestId('venue-card-conf-cvpr').click();
    await page.getByTestId('venue-detail').waitFor({ timeout: 4000 });
    await page.waitForTimeout(350);    const detail = await page.getByTestId('venue-detail').innerText();
    const sourceText = await page.getByTestId('venue-detail-source').innerText();
    const updatedText = await page.getByTestId('venue-detail-last-updated').innerText();
    const websiteCount = await page.getByTestId('venue-detail-website').count();
    await page.screenshot({ path: path.join(SHOTS, 'venue-detail.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(450);
    for (const needle of ['CCF', '模拟']) assertIncludes(detail, needle, 'venue detail');
    assertIncludes(sourceText, '模拟', 'venue source');
    assert(updatedText.trim().length > 0, 'venue last updated missing');
    assert(websiteCount > 0, 'venue website link missing');
    await page.getByTestId('venue-tab-calendar').click();
    await page.getByTestId('venue-calendar').waitFor({ timeout: 4000 });
    await page.waitForTimeout(400);
    await page.getByTestId('venue-tab-targets').click();
    await page.getByTestId('venue-targets-list').waitFor({ timeout: 4000 });
    assertIncludes(await page.getByTestId('venue-targets-list').innerText(), 'CVPR 2027', 'targets');
    await page.getByTestId('venue-add-target').first().click();
    await page.getByTestId('venue-target-add-modal').waitFor({ timeout: 4000 });
    await page.getByTestId('venue-target-add-cancel').click();
    await page.waitForTimeout(350);
  });
  await check('Review rebuttal, task toggle, revision log and response save', async () => {
    await goModule(page, 'review', 'review-workspace', 1400);
    await page.getByTestId('review-tab-rebuttal').click();
    await page.waitForTimeout(550);
    const rb = page.getByTestId('review-rebuttal');
    await rb.fill((await rb.inputValue()) + '\n\nR2.2 E2E rebuttal line.');
    await page.getByTestId('review-rebuttal-save').click();
    await page.waitForTimeout(700);
    let store = await readStore(page, 'eastex.project.v1');
    assertIncludes(store.submissions.find((s) => s.id === 'sub-iccv-2026').rebuttal, 'R2.2 E2E rebuttal line', 'rebuttal store');
    await page.getByTestId('review-tab-tasks').click();
    await page.waitForTimeout(550);
    const toggle = page.locator('[data-testid^="review-task-toggle-"]').first();
    const beforeState = await toggle.getAttribute('aria-checked');
    await toggle.click();
    await page.waitForTimeout(550);
    const afterState = await toggle.getAttribute('aria-checked');
    assert(beforeState !== afterState, 'task toggle failed');
    await page.getByTestId('review-task-add').click();
    await page.waitForTimeout(450);
    await page.getByTestId('review-task-form-title').fill('E2E task: add memory table');
    await page.getByTestId('review-task-submit').click();
    await page.waitForTimeout(700);
    assertIncludes(await page.getByTestId('review-task-list').innerText(), 'E2E task: add memory table', 'task list');
    await page.getByTestId('review-tab-revisions').click();
    await page.waitForTimeout(550);
    await page.getByTestId('review-revision-add').click();
    await page.waitForTimeout(450);
    await page.getByTestId('review-revision-form-summary').fill('E2E revision entry');
    await page.getByTestId('review-revision-form-detail').fill('Validated by E2E suite.');
    await page.getByTestId('review-revision-submit').click();
    await page.waitForTimeout(700);
    assertIncludes(await page.getByTestId('review-revision-log').innerText(), 'E2E revision entry', 'revision log');
    await page.getByTestId('review-tab-reviews').click();
    await page.waitForTimeout(550);
    await page.getByTestId('review-response').fill('E2E response: overhead table added to revision.');
    await page.getByTestId('review-response-save').click();
    await page.waitForTimeout(650);
    const store2 = await readStore(page, 'eastex.project.v1');
    assert(store2.reviewComments.some((c) => (c.response || '').includes('E2E response')), 'response not saved');
    await page.mouse.move(780, 500);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, 'review.png') });
  });
  await check('Settings theme, language, editor select, shortcut recording, backup and reset demo', async () => {
    await goModule(page, 'settings', 'settings-workspace', 1400);
    await page.getByTestId('settings-theme-light').click();
    await page.waitForTimeout(450);
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'settings theme');
    await page.getByTestId('settings-locale-en').click();
    await page.waitForTimeout(600);
    assert((await page.evaluate(() => document.documentElement.lang)) === 'en', 'settings locale');
    await page.getByTestId('settings-locale-zh').click();
    await page.getByTestId('settings-theme-dark').click();
    await page.waitForTimeout(550);
    await page.getByTestId('settings-editor-font-family').selectOption({ index: 1 });
    await page.waitForTimeout(500);
    let store = await readStore(page, 'eastex.app.v1');
    assert(store.settings.editor.fontFamily.length > 0, 'font family not saved');
    await page.getByTestId('settings-nav-shortcuts').click();
    await page.waitForTimeout(500);
    await page.getByTestId('settings-shortcut-record-save').click();
    await page.waitForTimeout(250);
    await page.keyboard.press('Control+Shift+S');
    await page.waitForTimeout(550);
    const combo = await page.getByTestId('shortcut-combo-save').getAttribute('aria-label');
    assert(/Ctrl/i.test(combo || '') && /Shift/i.test(combo || ''), 'shortcut not recorded: ' + combo);
    await page.getByTestId('shortcut-reset').click();
    await page.waitForTimeout(450);
    await page.getByTestId('settings-nav-storage').click();
    await page.waitForTimeout(500);
    await page.getByTestId('settings-backup-now').click();
    await page.waitForTimeout(500);
    const dl = page.waitForEvent('download', { timeout: 7000 });
    await page.getByTestId('settings-export-backup').click();
    const file = await dl;
    assert(/\.json$/.test(file.suggestedFilename()), 'backup file not json');
    await page.getByTestId('settings-reset-demo').click();
    await page.getByTestId('settings-reset-demo-confirm').waitFor({ timeout: 3000 });
    await page.getByTestId('settings-reset-demo-confirm').click();
    await page.waitForTimeout(3400);
    await page.getByTestId('dashboard').waitFor({ timeout: 8000 });
    store = await readStore(page, 'eastex.project.v1');
    assert(store.projects.length === 3, 'reset demo did not restore 3 projects: ' + store.projects.length);
    assert(!store.terms.some((t) => t.zh === 'E2E 术语'), 'reset demo did not clear added term');
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'reset demo did not reset theme');
    await page.waitForTimeout(700);
    await page.mouse.move(780, 500);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, 'dashboard-after-reset.png') });
  });
  await check('no console errors during module suite', async () => assert(errors.length === 0, errors.slice(0, 4).join(' || ')));
  await ctx.close();
}

/* ============================ SUITE 5 — Responsive & theme/locale audit ============================ */
console.log('\n[5/8] Responsive, light theme and English audit');
for (const cfg of [
  { name: '1440 light EN', width: 1440, height: 900, light: true, en: true },
  { name: '1280 dark ZH', width: 1280, height: 800, light: false, en: false },
  { name: '1920 dark ZH', width: 1920, height: 1080, light: false, en: false },
]) {
  const { ctx, page, errors } = await freshContext(browser, { viewport: { width: cfg.width, height: cfg.height } });
  if (cfg.light || cfg.en) {
    await goModule(page, 'settings', 'settings-workspace', 1000);
    if (cfg.light) { await page.getByTestId('settings-theme-light').click(); await page.waitForTimeout(350); }
    if (cfg.en) { await page.getByTestId('settings-locale-en').click(); await page.waitForTimeout(500); }
  }
  await check(cfg.name + ': all modules render without overflow or raw keys', async () => {
    const problems = [];
    for (const [mod, testid] of MODULES) {
      await page.getByTestId('activity-' + mod).click();
      await page.getByTestId(testid).waitFor({ timeout: 10000 });
      await page.waitForTimeout(mod === 'editor' ? 2800 : 750);
      const info = await page.evaluate((tid) => {
        const root = document.documentElement;
        const ws = document.querySelector('[data-testid="app-shell"] main');
        const text = document.body.innerText || '';
        const raw = Array.from(new Set(text.match(/\b(?:dashboard|editor|smartTable|literature|experiment|figure|venue|review|settings|sidebar|palette|dialog|ai|status|menu)\.[a-zA-Z][a-zA-Z0-9_.]+/g) || []));
        return { docW: root.scrollWidth, winW: window.innerWidth, wsW: ws ? ws.scrollWidth : 0, wsC: ws ? ws.clientWidth : 0, raw, rendered: !!document.querySelector('[data-testid="' + tid + '"]') };
      }, testid);
      if (!info.rendered) problems.push(mod + ':not-rendered');
      if (info.docW > info.winW + 1) problems.push(mod + ':doc-overflow-' + info.docW + '/' + info.winW);
      if (info.wsW > info.wsC + 2) problems.push(mod + ':ws-overflow-' + info.wsW + '/' + info.wsC);
      if (info.raw.length) problems.push(mod + ':raw-keys-' + info.raw.slice(0, 4).join(','));
    }
    assert(problems.length === 0, problems.join(' | '));
    assert(errors.length === 0, errors.slice(0, 4).join(' || '));
  });
  await page.getByTestId('activity-dashboard').click();
  await page.waitForTimeout(900);
  await page.mouse.move(780, 500);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'dashboard-' + cfg.width + (cfg.light ? '-light' : '') + (cfg.en ? '-en' : '') + '.png') });
  await ctx.close();
}

/* ============================ SUITE 6 — Persistence & AI bridge ============================ */
console.log('\n[6/8] Persistence, AI bridge and panel state');
{
  const { ctx, page, errors } = await freshContext(browser);
  await check('AI bridge opens closed panel and answers Dashboard recommendation', async () => {
    await page.getByTestId('ai-collapse').click();
    await page.waitForTimeout(450);
    assert((await page.getByTestId('ai-panel').count()) === 0, 'AI panel did not close');
    await page.getByTestId('dashboard-ai-rec-terms-cta').click();
    await page.getByTestId('ai-panel').waitFor({ timeout: 5000 });
    await page.waitForTimeout(2200);
    const messages = await page.getByTestId('ai-messages').innerText();
    assert(/术语|semantic anchor|terminolog/i.test(messages), 'AI reply missing');
  });
  await check('editor state, notes, settings and layout persist across reload', async () => {
    await page.getByTestId('theme-toggle').click();
    await page.waitForTimeout(350);
    await page.getByTestId('ai-collapse').click();
    await page.waitForTimeout(350);
    await page.locator('[data-testid="ai-rail-open"]').click();
    await page.waitForTimeout(450);
    await goModule(page, 'literature', 'literature-workspace', 1300);
    await page.locator('[data-testid^="lit-item-"]').first().click();
    await page.getByTestId('lit-reader-tab-notes').click();
    await page.waitForTimeout(450);
    await page.getByTestId('lit-notes').fill('PERSIST_NOTE_MARKER');
    await page.getByTestId('lit-notes').blur();
    await page.waitForTimeout(900);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1600);
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'theme not persisted');
    const store = await readStore(page, 'eastex.project.v1');
    assert(store.references.some((r) => r.notes.includes('PERSIST_NOTE_MARKER')), 'notes not persisted after reload');
  });
  await check('no console errors during persistence suite', async () => assert(errors.length === 0, errors.slice(0, 4).join(' || ')));
  await ctx.close();
}

/* ============================ SUITES 7–8 — V0.2 real filesystem & import ============================ */
const { runV02Suites } = await import('./e2e-v02.mjs');
await runV02Suites({ browser, check, freshContext, resetDemoViaSettings, serviceJson, readStore, goModule, SHOTS });
results.suites.v02 = { passed: results.passed, failed: results.failed };
}

/* ============================ V0.3 — Visual LaTeX Engine suites ============================ */
if (!skipV03 && !onlyV04) {
  const passedBeforeV03 = results.passed;
  const failedBeforeV03 = results.failed;
  const { runV03Suites } = await import('./e2e-v03.mjs');
  await runV03Suites({ browser, check, freshContext, resetDemoViaSettings, serviceJson, readStore, goModule, SHOTS, BASE });
  results.suites.v03 = { passed: results.passed - passedBeforeV03, failed: results.failed - failedBeforeV03 };
}

/* ============================ V0.4 — AI Research Copilot suites ============================ */
if (!skipV04 && !onlyV03) {
  const passedBeforeV04 = results.passed;
  const failedBeforeV04 = results.failed;
  const { runV04Suites } = await import('./e2e-v04.mjs');
  await runV04Suites({ browser, check, freshContext, resetDemoViaSettings, serviceJson, readStore, goModule, SHOTS, BASE, DATA_DIR: activeStack ? activeStack.dataDir : null });
  results.suites.v04 = { passed: results.passed - passedBeforeV04, failed: results.failed - failedBeforeV04 };
}
}

/* ============================ Runner — isolated temp stack or explicit E2E_BASE_URL ============================ */
async function runIsolatedRunner() {
  const runnerStartedAt = Date.now();
  const keep = isKeepEnabled();
  const legacyBaseUrl = (process.env.E2E_BASE_URL || '').trim().replace(/\/+$/, '');
  const stackMode = String(process.env.EASYTEX_E2E_STACK_MODE || 'preview').trim().toLowerCase() || 'preview';
  const distDirEnv = (process.env.EASYTEX_E2E_DIST_DIR || '').trim();
  const isolated = !legacyBaseUrl;
  let stack = null;
  let beforeSnapshot = null;
  let report = null;
  let runError = null;
  let verificationError = null;
  let exitCode = 1;

  results.isolation = { mode: isolated ? 'isolated' : 'legacy', baseUrl: legacyBaseUrl || null, stackMode, distDir: distDirEnv || 'dist' };
  const onlyV03Run = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_V03_ONLY || '').trim().toLowerCase());
  const skipV03Run = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_SKIP_V03 || '').trim().toLowerCase());
  const onlyV04Run = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_V04_ONLY || '').trim().toLowerCase());
  const skipV04Run = ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_SKIP_V04 || '').trim().toLowerCase());
  console.log('\n=== EasyTex E2E — ' + (isolated ? 'isolated temporary ' + stackMode + ' stack' : 'legacy E2E_BASE_URL') + ' ===');
  if (isolated) {
    const suiteSelection = onlyV04Run
      ? 'V0.4 only (E2E_V04_ONLY=1)'
      : onlyV03Run
        ? 'V0.3 only (E2E_V03_ONLY=1)'
        : skipV03Run
          ? 'V0.2 only (E2E_SKIP_V03=1)'
          : skipV04Run
            ? 'V0.2 + V0.3 (E2E_SKIP_V04=1)'
            : 'V0.2 + V0.3 + V0.4';
    console.log('Suites: ' + suiteSelection + '; preview source: ' + (stackMode === 'dev' ? 'live Vite dev server (src/)' : (distDirEnv || 'dist') + '/'));
  }

  if (!isolated) {
    BASE = legacyBaseUrl;
    results.isolation.baseUrl = BASE;
    console.log('E2E_BASE_URL is set -> using ' + BASE);
    console.log('Legacy mode: no isolated stack is started; repo .eastex is NOT snapshotted/protected and reset-demo may modify it.');
    console.log('Unset E2E_BASE_URL to run against a temporary data dir on dedicated ports.');
  } else {
    if (stackMode !== 'dev') {
      const distIndex = distDirEnv ? path.resolve(ROOT, distDirEnv) : path.join(ROOT, 'dist');
      if (!fs.existsSync(path.join(distIndex, 'index.html'))) {
        throw new Error('dist/index.html is missing; run "npm run build" before the isolated E2E suite (or set EASYTEX_E2E_DIST_DIR to a draft build).');
      }
    }
    beforeSnapshot = snapshotDir(REPO_DATA_DIR);
    console.log('Repo data snapshot before: ' + summarizeSnapshot(beforeSnapshot));
    try {
      stack = await startIsolatedStack({ keep, build: false, requireSeedProjects: true, mode: stackMode, distDir: distDirEnv || undefined });
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      results.isolation.stackStartError = message;
      results.finishedAt = new Date().toISOString();
      console.error('\n[E2E] failed to start isolated stack: ' + message);
      const after = snapshotDir(REPO_DATA_DIR);
      const changed = beforeSnapshot.fingerprint !== after.fingerprint;
      results.isolation.repoDataUnchanged = !changed;
      results.isolation.repoFingerprint = beforeSnapshot.fingerprint;
      console.error('Repo data snapshot after failed startup: ' + summarizeSnapshot(after) + (changed ? ' [CHANGED]' : ' [unchanged]'));
      // Do not clobber report.json from a previous completed run; keep startup failures separate.
      try { fs.writeFileSync(path.join(SHOTS, 'report.startup-failed.json'), JSON.stringify(results, null, 2)); } catch { /* ignore */ }
      console.error('Total elapsed: ' + formatDuration(Date.now() - runnerStartedAt));
      return 1;
    }
    BASE = stack.baseUrl;
    activeStack = stack;
  }

  const stackStartupMs = stack ? stack.timings.totalStartupMs || 0 : 0;

  try {
    await runSuites();
    exitCode = results.failed ? 1 : 0;
  } catch (error) {
    runError = error;
    console.error('\n[E2E] runner error: ' + (error && error.stack ? error.stack : error));
    exitCode = 1;
  } finally {
    try {
      if (browser) {
        await browser.close().catch(() => undefined);
        browser = null;
      }
    } catch { /* ignore */ }
    results.finishedAt = new Date().toISOString();
    const elapsed = Date.now() - runnerStartedAt;

    if (isolated && stack) {
      try {
        // Suite 8 ends by resetting the demo dataset, so a green run must have the 3 seed
        // projects present in the temp data dir. If tests failed, only dir usage is required.
        report = await finalizeIsolation({ stack, beforeSnapshot, requireSeedProjects: results.failed === 0 && !runError });
        results.isolation = {
          ...results.isolation,
          mode: 'isolated',
          stackMode: stack.mode,
          distDir: stack.distDir,
          url: stack.baseUrl,
          webPort: stack.webPort,
          servicePort: stack.servicePort,
          tempDataDir: stack.dataDir,
          tempRoot: stack.tempRoot,
          stackStartupMs: Math.round(stackStartupMs),
          startupTimingsMs: stack.timings,
          tempDataUsed: report.used.ok,
          projectDirs: report.used.projectDirs,
          runtimePort: report.used.runtimePort,
          tempCleaned: report.cleaned,
          tempKept: report.kept,
          portsReleased: report.stopState.portsReleased,
          repoDataBefore: { exists: beforeSnapshot.exists, fileCount: beforeSnapshot.fileCount, fingerprint: beforeSnapshot.fingerprint },
          repoDataAfter: { exists: report.afterSnapshot.exists, fileCount: report.afterSnapshot.fileCount, fingerprint: report.afterSnapshot.fingerprint },
          repoDataUnchanged: report.changes.length === 0,
          changes: report.changes,
          problems: report.problems,
        };
        if (!report.ok) {
          verificationError = new Error('Isolation verification failed:\n' + report.problems.map((p) => '  - ' + p).join('\n'));
          exitCode = 1;
        }
      } catch (error) {
        verificationError = error;
        exitCode = 1;
        console.error('[E2E] isolation finalization error: ' + (error && error.stack ? error.stack : error));
      }
    }

    results.elapsedMs = elapsed;
    try { fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify(results, null, 2)); } catch (error) { console.error('[E2E] failed to write report.json: ' + error); }
    console.log('\n============================================');
    console.log('E2E RESULT: ' + results.passed + ' passed, ' + results.failed + ' failed');
    if (results.suites && (results.suites.v02 || results.suites.v03 || results.suites.v04)) {
      const parts = [];
      if (results.suites.v02) parts.push('V0.2: ' + results.suites.v02.passed + ' passed, ' + results.suites.v02.failed + ' failed');
      if (results.suites.v03) parts.push('V0.3: ' + results.suites.v03.passed + ' passed, ' + results.suites.v03.failed + ' failed');
      if (results.suites.v04) parts.push('V0.4: ' + results.suites.v04.passed + ' passed, ' + results.suites.v04.failed + ' failed');
      console.log('  ' + parts.join(' | '));
    }
    if (results.failures.length) { for (const f of results.failures) console.log('  - ' + f.name + ': ' + f.message.split('\n')[0]); }
    console.log('Screenshots: ' + SHOTS);

    if (isolated && stack && report) {
      console.log('\n=== Isolation verification ===');
      console.log(formatIsolationReport({ stack, beforeSnapshot, report }));
      console.log('  repo .eastex unchanged: ' + (report.changes.length === 0 ? 'YES' : 'NO'));
      if (report.kept) console.log('  temp dir kept (E2E_KEEP=1): ' + stack.tempRoot + ' (stack log: ' + stack.logPath + ')');
      if (report.ok) {
        console.log('ISOLATION RESULT: PASS — ' + (report.kept ? 'temp data used, temp dir KEPT by E2E_KEEP=1' : 'temp data used and cleaned') + '; repo .eastex untouched');
      } else {
        console.log('ISOLATION RESULT: FAIL\n' + report.problems.map((p) => '  - ' + p).join('\n'));
      }
    } else if (isolated && stack && !report) {
      console.log('\nISOLATION RESULT: FAIL — isolation verification did not complete');
    } else if (!isolated) {
      console.log('\nIsolation: skipped (legacy E2E_BASE_URL mode: ' + BASE + ')');
    }

    if (runError) console.log('\nRunner error:\n' + (runError.stack || runError));
    if (verificationError) console.log('\n' + verificationError.message);
    console.log('\nTotal elapsed: ' + formatDuration(elapsed) + (stack ? ' (stack startup ' + formatDuration(stackStartupMs) + ')' : ''));
  }

  return exitCode;
}

runIsolatedRunner()
  .then((code) => { process.exitCode = code; process.exit(code); })
  .catch((error) => {
    console.error('[E2E] fatal runner failure: ' + (error && error.stack ? error.stack : error));
    process.exit(1);
  });
