import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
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
import { startAiStubServer, E2E_STUB_KEY } from './ai-stub-server.mjs';

process.chdir(ROOT);
const OUT = process.env.CAPTURE_OUT_DIR ? path.resolve(process.env.CAPTURE_OUT_DIR) : path.join(ROOT, 'docs', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const AI_FIXTURES = path.resolve('tests/fixtures/ai');
const DIST_DIR = (process.env.EASYTEX_E2E_DIST_DIR || '').trim() || undefined;

let BASE = '';
let browser = null;

async function fresh(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(1500);
  return { ctx, page };
}

async function snap(page, name, wait = 600) {
  await page.mouse.move(760, 480);
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(OUT, name + '.png') });
  console.log('saved ' + name + '.png');
}

async function resetDemo(page) {
  await page.getByTestId('activity-settings').click();
  await page.getByTestId('settings-workspace').waitFor({ timeout: 10000 });
  await page.waitForTimeout(700);
  await page.getByTestId('settings-nav-storage').click();
  await page.waitForTimeout(500);
  await page.getByTestId('settings-reset-demo').click();
  await page.getByTestId('settings-reset-demo-confirm').waitFor({ timeout: 4000 });
  await page.getByTestId('settings-reset-demo-confirm').click();
  await page.getByTestId('dashboard').waitFor({ timeout: 8000 });
  await page.waitForTimeout(3600);
}

async function gotoEditor(page) {
  await page.getByTestId('activity-editor').click();
  await page.getByTestId('editor-workspace').waitFor({ timeout: 15000 });
  await page.locator('.monaco-editor').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
}

async function ensureAiPanel(page) {
  if ((await page.locator('[data-testid="ai-panel"]').count()) === 0) {
    await page.getByTestId('editor-hide-ai').click().catch(() => undefined);
    await page.getByTestId('ai-panel').waitFor({ timeout: 10000 });
  }
  await page.getByTestId('ai-model-bar').waitFor({ timeout: 10000 });
  await page.waitForTimeout(700);
}

async function compileTrusted(page, timeout = 180000) {
  await page.getByTestId('compile-button').click();
  await page.getByTestId('trust-compile-modal').waitFor({ timeout: 8000 }).catch(() => undefined);
  if (await page.locator('[data-testid="trust-compile-confirm"]').count()) {
    await page.getByTestId('trust-compile-confirm').click();
  }
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="status-compile"]');
    return el && ['success', 'warning', 'error'].includes(el.getAttribute('data-status') || '');
  }, null, { timeout });
  const status = await page.getByTestId('status-compile').getAttribute('data-status');
  if (status !== 'success' && status !== 'warning') {
    const logText = await page.getByTestId('compile-log-content').innerText().catch(() => '');
    throw new Error('compile failed (' + status + '): ' + logText.slice(0, 400).replace(/\n/g, ' | '));
  }
  await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="real-pdf-viewer"]')?.getAttribute('data-state') === 'ready', null, { timeout: 30000 }).catch(() => undefined);
  await page.waitForTimeout(900);
  return status;
}

function buildFixtureZip(root, outPath) {
  const entries = {};
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const next = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) walk(full, next);
      else entries[next] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(root, '');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(zipSync(entries, { level: 6 })));
  return outPath;
}

async function importFixture(page, fixture, projectName) {
  const root = path.join(AI_FIXTURES, fixture);
  const zipPath = buildFixtureZip(root, path.join(OUT, '.fixtures', 'ai-' + fixture + '.zip'));
  await page.getByTestId('activity-dashboard').click();
  await page.getByTestId('dashboard').waitFor({ timeout: 10000 });
  await page.waitForTimeout(600);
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
}

async function sendChat(page, text, timeout = 60000) {
  const before = await page.locator('[data-testid="ai-message-assistant"]').count();
  await page.getByTestId('ai-input').fill(text);
  await page.getByTestId('ai-send').click();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="ai-message-assistant"]').length > n, before, { timeout: 15000 });
  await page.waitForFunction((n) => {
    const msgs = [...document.querySelectorAll('[data-testid="ai-message-assistant"]')];
    const last = msgs[msgs.length - 1];
    if (!last || msgs.length <= n) return false;
    return last.getAttribute('data-streaming') === 'false' && !document.querySelector('[data-testid="ai-pending"]');
  }, before, { timeout });
  await page.waitForTimeout(900);
}

async function scrollAiTo(page, selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, selector);
  await page.waitForTimeout(650);
}

/* ------------------------------ scenes ------------------------------ */

async function sceneSettings() {
  const { ctx, page } = await fresh(1600, 1100);
  try {
    await page.getByTestId('activity-settings').click();
    await page.getByTestId('settings-workspace').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.getByTestId('settings-nav-ai').click();
    await page.waitForFunction(() => {
      const list = document.querySelector('[data-testid="settings-ai-config-list"]');
      const loading = document.querySelector('[data-testid="settings-ai-config-loading"]');
      return !!list && !loading;
    }, null, { timeout: 15000 });
    await page.waitForTimeout(700);
    // Select the stub config (session key + privacy note) and run a real HTTP test.
    await page.locator('[data-testid="settings-ai-config-item-cfg-capture-stub"]').click();
    await page.waitForTimeout(800);
    await page.getByTestId('settings-ai-test').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="settings-ai-test-result"]')?.getAttribute('data-state') === 'ok', null, { timeout: 15000 });
    await page.waitForTimeout(600);
    await page.getByTestId('settings-ai-config-apikey').scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await snap(page, 'v04-ai-settings', 600);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

async function sceneAssistantAndPlan() {
  const { ctx, page } = await fresh(1600, 1400);
  try {
    await resetDemo(page);
    await importFixture(page, 'agent-table', 'V04 Capture Table');
    await compileTrusted(page);
    await ensureAiPanel(page);
    await page.getByTestId('ai-model-select').selectOption('cfg-capture-test');
    await page.waitForTimeout(900);
    await page.getByTestId('ai-scope-select').selectOption('project');
    await page.waitForTimeout(600);
    // Turn 1: fabricated citation -> unverified citation block.
    await sendChat(page, 'Summarize related work and cite sources. [eastex-test:fake-citation]', 45000);
    await page.getByTestId('ai-message-assistant').last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await snap(page, 'v04-ai-citations', 600);
    // Turn 2: table agent -> tool steps + direction-gated plan card.
    await sendChat(page, 'Format the table for me [eastex-test:table-agent]', 90000);
    // Expand context sources on the table-agent reply.
    const expanded = await page.evaluate(() => document.querySelector('[data-testid="ai-context-sources-toggle"]')?.getAttribute('aria-expanded'));
    if (expanded !== 'true') {
      await page.getByTestId('ai-context-sources-toggle').last().click();
      await page.waitForTimeout(600);
    }
    // Pick the proposed direction so the confirmation button is enabled.
    await page.locator('[data-testid="ai-plan-card"] [data-testid="ai-plan-direction-5"]').selectOption('max');
    await page.waitForTimeout(600);
    // Scroll the message list to the top: model bar + citations + tool steps + draft plan card.
    const scrollMessages = async (where) => {
      await page.evaluate((pos) => {
        let el = document.querySelector('[data-testid="ai-messages"]');
        while (el && el !== document.body) {
          const style = getComputedStyle(el);
          if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 10) {
            el.scrollTop = pos === 'top' ? 0 : el.scrollHeight;
            return;
          }
          el = el.parentElement;
        }
      }, where);
      await page.waitForTimeout(800);
    };
    // Tool steps + top of plan card (between citations and draft plan detail).
    await page.locator('[data-testid="ai-tool-calls"]').last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(750);
    await snap(page, 'v04-ai-tools', 650);
    await scrollMessages('top');
    await snap(page, 'v04-ai-assistant', 700);
    // Taller viewport at the bottom: draft plan card details + context sources.
    await page.setViewportSize({ width: 1600, height: 1800 });
    await page.waitForTimeout(500);
    await scrollMessages('bottom');
    await snap(page, 'v04-ai-plan-draft', 700);
    await page.setViewportSize({ width: 1600, height: 1400 });
    await page.waitForTimeout(700);
    // Confirm directions -> auto trial -> validation.
    await page.getByTestId('ai-plan-confirm-directions').click();
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="ai-plan-card"]');
      return card && card.getAttribute('data-plan-status') === 'trial-ready' && card.querySelector('[data-testid="ai-plan-validation"]')?.getAttribute('data-status') !== 'none';
    }, null, { timeout: 90000 });
    await page.waitForTimeout(1000);
    const validation = page.locator('[data-testid="ai-plan-validation"]');
    await validation.scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    await snap(page, 'v04-plan-confirm', 700);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

async function sceneWriting() {
  const { ctx, page } = await fresh(1600, 1400);
  try {
    await resetDemo(page);
    await importFixture(page, 'writing-paper', 'V04 Capture Writing');
    await compileTrusted(page);
    await page.getByTestId('editor-ai-writing').click();
    await page.getByTestId('ai-writing-panel').waitFor({ timeout: 10000 });
    await page.waitForTimeout(900);
    await page.getByTestId('ai-writing-mode-bilingual').click();
    await page.waitForTimeout(700);
    await page.getByTestId('ai-writing-zh').fill('本文提出 GeoAnchor 框架，在开放词汇分割任务上取得 52.3% 的 mIoU，并显著降低推理延迟。');
    await page.waitForTimeout(700);
    // Ensure a target paragraph is selected (defaults to paragraph 0; select explicitly if needed).
    const pv = await page.getByTestId('ai-writing-paragraph').inputValue();
    if (!pv) {
      const firstVal = await page.evaluate(() => {
        const sel = document.querySelector('[data-testid="ai-writing-paragraph"]');
        const opt = [...(sel?.options || [])].find((o) => o.value);
        return opt ? opt.value : '';
      });
      if (firstVal) {
        await page.getByTestId('ai-writing-paragraph').selectOption(firstVal);
        await page.waitForTimeout(600);
      }
    }
    await page.getByTestId('ai-writing-generate').click();
    await page.waitForFunction(() => !!document.querySelector('[data-testid="ai-writing-result"]') && !document.querySelector('[data-testid="ai-writing-running"]'), null, { timeout: 90000 });
    await page.waitForTimeout(1400);
    const panel = page.getByTestId('ai-writing-panel');
    await panel.evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(500);
    await snap(page, 'v04-ai-writing', 700);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

async function sceneLiteratureAndTerms() {
  const { ctx, page } = await fresh(1600, 1100);
  try {
    await resetDemo(page);
    await page.getByTestId('activity-literature').click();
    await page.getByTestId('literature-workspace').waitFor({ timeout: 15000 });
    await page.waitForTimeout(900);
    await page.getByTestId('lit-pdf-input').setInputFiles(path.resolve('tests/fixtures/ai/knowledge-paper/paper.pdf'));
    await page.waitForFunction(() => document.querySelectorAll('[data-testid^="lit-doc-lit-"]').length > 0, null, { timeout: 30000 });
    const docId = await page.evaluate(() => {
      const el = document.querySelector('[data-testid^="lit-doc-lit-"]');
      return el ? el.getAttribute('data-testid').slice('lit-doc-'.length) : '';
    });
    if (!docId) throw new Error('literature doc card missing after upload');
    await page.waitForFunction((id) => document.querySelector('[data-testid="lit-doc-status-' + id + '"]')?.getAttribute('data-status') === 'ok', docId, { timeout: 30000 });
    await page.waitForTimeout(800);
    // Full-text search overlay.
    await page.getByTestId('lit-fulltext-search').fill('Semantic Anchor Bank');
    await page.getByTestId('lit-fulltext-search-btn').click();
    await page.waitForSelector('[data-testid="lit-fulltext-results"]', { timeout: 15000 });
    await page.waitForTimeout(800);
    await snap(page, 'v04-lit-fulltext', 600);
    // Open the first hit -> reader at the hit page, then search inside the reader.
    await page.locator('[data-testid^="lit-result-ch-"]').first().click();
    await page.getByTestId('lit-reader-modal').waitFor({ timeout: 15000 });
    await page.getByTestId('lit-reader-page-indicator').waitFor({ timeout: 10000 });
    await page.waitForTimeout(1100);
    await page.getByTestId('lit-reader-search').fill('Semantic Anchor Bank');
    await page.getByTestId('lit-reader-search-btn').click();
    await page.waitForSelector('[data-testid="lit-reader-search-results"]', { timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(900);
    await snap(page, 'v04-lit-reader', 700);
    await page.getByTestId('lit-reader-close').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="lit-reader-modal"]'), null, { timeout: 10000 });
    await page.waitForTimeout(700);
    await page.getByTestId('lit-fulltext-clear').click().catch(() => undefined);
    await page.waitForTimeout(500);
    // Extract terminology candidates -> project terms tab (candidates + sources + conflicts).
    await page.getByTestId('lit-extract-terms').click();
    await page.waitForFunction(() => {
      const panel = document.querySelector('[data-testid="lit-panel-project-terms"]');
      return panel && panel.offsetParent !== null && !!document.querySelector('[data-testid="project-term-table"]');
    }, null, { timeout: 45000 });
    await page.waitForTimeout(1100);
    await page.evaluate(() => {
      const table = document.querySelector('[data-testid="project-term-table"]');
      if (table) table.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
    await page.waitForTimeout(600);
    await snap(page, 'v04-project-terms', 700);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

async function main() {
  const startedAt = Date.now();
  const keep = isKeepEnabled();
  const isolated = true;
  let stack = null;
  let stub = null;
  let beforeSnapshot = null;
  let report = null;
  let exitCode = 0;
  const failures = [];
  if (process.env.CAPTURE_BASE_URL) {
    console.error('[CAPTURE-V04] CAPTURE_BASE_URL is not supported; this script always uses an isolated temporary stack.');
    return 1;
  }
  const distDir = DIST_DIR || path.join(ROOT, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    console.error('dist/index.html is missing (' + distDir + '); run "npm run build" first (or set EASYTEX_E2E_DIST_DIR).');
    return 1;
  }
  beforeSnapshot = snapshotDir(REPO_DATA_DIR);
  console.log('Repo data snapshot before: ' + summarizeSnapshot(beforeSnapshot));
  try {
    stub = await startAiStubServer({ chunkDelayMs: 5, slowDelayMs: 120 });
    stack = await startIsolatedStack({ keep, build: false, requireSeedProjects: false, mode: 'preview', distDir: DIST_DIR });
    BASE = stack.baseUrl;
    // Seed AI configs via API inside the isolated stack (eastex-test + local stub with session key).
    const token = (await (await fetch(BASE + '/api/auth', { method: 'POST', headers: { Origin: BASE } })).json()).token;
    const headers = { Origin: BASE, 'X-EasyTex-Token': token, 'Content-Type': 'application/json' };
    const now = new Date().toISOString();
    const configs = [
      { id: 'cfg-capture-test', name: 'EasyTex 测试模型（模拟）', provider: 'eastex-test', endpoint: 'test://eastex-test', model: 'eastex-test', temperature: 0.2, maxTokens: 1024, contextWindow: 32000, timeoutMs: 20000, stream: true, isLocal: true, enabled: true, createdAt: now, updatedAt: now },
      { id: 'cfg-capture-stub', name: 'E2E Stub（本地 OpenAI 兼容）', provider: 'openai-compatible', endpoint: stub.baseUrl, model: 'e2e-stub', temperature: 0.2, maxTokens: 1024, contextWindow: 32000, timeoutMs: 20000, stream: true, isLocal: true, enabled: true, createdAt: now, updatedAt: now },
    ];
    const putRes = await fetch(BASE + '/api/ai/config', { method: 'PUT', headers, body: JSON.stringify({ configs, activeConfigId: 'cfg-capture-test' }) });
    if (!putRes.ok) throw new Error('seed AI config failed: ' + putRes.status + ' ' + (await putRes.text()).slice(0, 160));
    const keyRes = await fetch(BASE + '/api/ai/keys', { method: 'POST', headers, body: JSON.stringify({ configId: 'cfg-capture-stub', apiKey: E2E_STUB_KEY }) });
    if (!keyRes.ok) throw new Error('seed stub session key failed: ' + keyRes.status);
    console.log('[capture-v04] isolated stack ready: ' + BASE + ' (temp data: ' + stack.dataDir + '); AI configs seeded (eastex-test active + stub with session key)');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const sceneFilter = (process.env.CAPTURE_V04_SCENES || '').split(',').map((s) => s.trim()).filter(Boolean);
    const allScenes = [
      ['settings', sceneSettings],
      ['assistant', sceneAssistantAndPlan],
      ['writing', sceneWriting],
      ['literature', sceneLiteratureAndTerms],
    ];
    const scenes = sceneFilter.length ? allScenes.filter(([name]) => sceneFilter.includes(name)) : allScenes;
    for (const [name, fn] of scenes) {
      try {
        await fn();
      } catch (error) {
        const message = String(error && error.stack ? error.stack : error);
        failures.push(name + ': ' + message);
        exitCode = 1;
        console.error('[capture-v04] scene "' + name + '" failed: ' + message.split('\n').slice(0, 4).join(' | '));
      }
    }
    console.log('DONE (' + (scenes.length - failures.length) + '/' + scenes.length + ' scenes)');
  } catch (error) {
    exitCode = 1;
    console.error('[capture-v04] fatal: ' + (error && error.stack ? error.stack : error));
  } finally {
    try {
      if (browser) {
        await browser.close().catch(() => undefined);
        browser = null;
      }
    } catch { /* ignore */ }
    try {
      if (stub) await stub.close();
    } catch { /* ignore */ }
    const elapsed = Date.now() - startedAt;
    if (isolated && stack) {
      try {
        report = await finalizeIsolation({ stack, beforeSnapshot, requireSeedProjects: false });
        if (!report.ok) {
          exitCode = 1;
          console.error('[capture-v04] isolation verification failed: ' + report.problems.join('; '));
        }
      } catch (error) {
        exitCode = 1;
        console.error('[capture-v04] isolation finalization error: ' + (error && error.message ? error.message : error));
      }
    }
    console.log('\n============================================');
    if (stack && report) {
      console.log('=== Isolation verification ===');
      console.log(formatIsolationReport({ stack, beforeSnapshot, report }));
      console.log('  repo .eastex unchanged: ' + (report.changes.length === 0 ? 'YES' : 'NO'));
      if (report.kept) console.log('  temp dir kept (E2E_KEEP=1): ' + stack.tempRoot);
      console.log('ISOLATION RESULT: ' + (report.ok ? 'PASS — temp data used and cleaned; repo .eastex untouched' : 'FAIL'));
    }
    if (failures.length) console.log('\nScene failures:\n' + failures.map((f) => '  - ' + f).join('\n'));
    console.log('\nTotal elapsed: ' + formatDuration(elapsed) + (stack ? ' (stack startup ' + formatDuration(stack.timings.totalStartupMs || 0) + ')' : ''));
    console.log('Screenshots written to: ' + OUT);
    for (const name of ['v04-ai-settings', 'v04-ai-assistant', 'v04-ai-citations', 'v04-ai-tools', 'v04-ai-plan-draft', 'v04-plan-confirm', 'v04-ai-writing', 'v04-lit-fulltext', 'v04-lit-reader', 'v04-project-terms']) {
      const file = path.join(OUT, name + '.png');
      if (fs.existsSync(file)) console.log('  ' + path.basename(file) + '  ' + Math.round(fs.statSync(file).size / 1024) + ' KB');
    }
  }
  return exitCode;
}

main()
  .then((code) => { process.exitCode = code; process.exit(code); })
  .catch((error) => {
    console.error('[capture-v04] fatal failure: ' + (error && error.stack ? error.stack : error));
    process.exit(1);
  });
