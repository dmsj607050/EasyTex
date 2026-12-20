#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { startIsolatedStack, snapshotDir, summarizeSnapshot, finalizeIsolation, REPO_DATA_DIR } from './e2e-stack.mjs';

process.env.EASYTEX_REQUIRE_LOGIN = '0';
const SHOTS = path.join(process.cwd(), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const before = snapshotDir(REPO_DATA_DIR);
const stack = await startIsolatedStack({ build: false, keep: false, requireSeedProjects: false });
console.log('stack', stack.baseUrl);
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|403|404|409|410|413|429)/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message.slice(0, 200)));

  await page.goto(stack.baseUrl, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(1400);
  // Create a fresh project via the dashboard dialog (fresh temp data has none).
  await page.getByTestId('dashboard-new-project').click();
  await page.getByTestId('new-project-name').waitFor({ timeout: 5000 });
  await page.getByTestId('new-project-name').fill('Live Translation Smoke');
  await page.getByTestId('new-project-title').fill('Live Translation Smoke');
  await page.locator('button[form="new-project-form"]').click();
  await page.getByTestId('new-project-name').waitFor({ state: 'detached', timeout: 10000 }).catch(() => undefined);
  await page.waitForTimeout(1200);

  await page.getByTestId('activity-editor').click();
  await page.getByTestId('editor-workspace').waitFor({ timeout: 15000 });
  try { await page.locator('.monaco-editor').waitFor({ timeout: 20000 }); } catch (err) {
    await page.screenshot({ path: path.join(SHOTS, 'live-translation-debug-no-editor.png') });
    const bt = (await page.locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 3000);
    throw new Error('no monaco; body=' + bt);
  }
  await page.waitForTimeout(1500);
  // Use source-only mode so the editor pane is wide: this is where the card
  // must stretch to the editor's width (not stay a fixed 380px square).
  const sourceMode = page.getByTestId('editor-mode-source');
  if (await sourceMode.count()) { await sourceMode.click(); await page.waitForTimeout(900); }

  const report = { ok: false, steps: {} };
  report.steps.toggleVisible = (await page.getByTestId('editor-live-translation').count()) === 1;
  report.steps.noCardBeforeToggle = (await page.getByTestId('live-translation-card').count()) === 0;
  await page.getByTestId('editor-live-translation').click();
  await page.getByTestId('live-translation-card').waitFor({ timeout: 6000 });
  await page.waitForTimeout(400);
  report.steps.cardVisible = true;
  report.steps.contrastDark = await page.getByTestId('live-translation-card').getAttribute('data-contrast');
  report.steps.sourceTheme = await page.getByTestId('live-translation-card').getAttribute('data-source-theme');
  const widthInfo = await page.evaluate(() => {
    const editor = document.querySelector('[data-testid="source-editor"]')?.getBoundingClientRect();
    const card = document.querySelector('[data-testid="live-translation-card"]')?.getBoundingClientRect();
    return { editorWidth: Math.round(editor?.width ?? 0), cardWidth: Math.round(card?.width ?? 0) };
  });
  report.steps.editorWidth = widthInfo.editorWidth;
  report.steps.cardWidth = widthInfo.cardWidth;
  report.steps.cardIsEditorWidth = widthInfo.editorWidth > 0 && widthInfo.cardWidth >= widthInfo.editorWidth - 40;

  // Put the cursor inside a prose paragraph (line containing this text).
  const line = page.locator('.view-line', { hasText: 'Start writing your introduction here' }).first();
  await line.waitFor({ timeout: 8000 });
  await line.click({ position: { x: 40, y: 8 } });
  await page.waitForFunction(() => document.querySelector('[data-testid="live-translation-card"]')?.getAttribute('data-status') === 'error', null, { timeout: 15000 });
  report.steps.errorWithoutModel = await page.getByTestId('live-translation-error').innerText();
  report.steps.errorCode = await page.getByTestId('live-translation-card').getAttribute('data-error-code');
  report.steps.settingsButton = (await page.getByTestId('live-translation-open-settings').count()) === 1;
  report.steps.retryButton = (await page.getByTestId('live-translation-retry').count()) === 1;
  await page.screenshot({ path: path.join(SHOTS, 'live-translation-error.png') });

  // Configure the deterministic eastex-test provider through the local API and retry.
  const put = await page.evaluate(async () => {
    const auth = await (await fetch('/api/auth', { method: 'POST' })).json();
    const headers = { 'Content-Type': 'application/json', 'X-EasyTex-Token': auth.token };
    const state = await (await fetch('/api/ai/config', { headers })).json();
    const now = new Date().toISOString();
    const cfg = { id: 'cfg-live-translation-smoke', name: 'Live translation smoke', provider: 'eastex-test', endpoint: 'test://eastex-test', model: 'eastex-test', temperature: 0.2, maxTokens: 1024, contextWindow: 32000, timeoutMs: 20000, stream: true, isLocal: true, enabled: true, createdAt: now, updatedAt: now };
    const configs = state.configs.filter((c) => c.id !== cfg.id).map((c) => ({ id: c.id, name: c.name, provider: c.provider, endpoint: c.endpoint, model: c.model, temperature: c.temperature, maxTokens: c.maxTokens, contextWindow: c.contextWindow, timeoutMs: c.timeoutMs, stream: c.stream, isLocal: c.isLocal, enabled: c.enabled, ...(c.apiKeyEnv ? { apiKeyEnv: c.apiKeyEnv } : {}), ...(c.apiVersion ? { apiVersion: c.apiVersion } : {}), createdAt: c.createdAt, updatedAt: c.updatedAt }));
    const res = await fetch('/api/ai/config', { method: 'PUT', headers, body: JSON.stringify({ configs: [...configs, cfg], activeConfigId: cfg.id }) });
    return { status: res.status, text: (await res.text()).slice(0, 200) };
  });
  report.steps.aiConfigPutStatus = put.status;
  await page.waitForTimeout(500);
  await page.getByTestId('live-translation-retry').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="live-translation-card"]')?.getAttribute('data-status') === 'done', null, { timeout: 30000 });
  report.steps.candidate = (await page.getByTestId('live-translation-text').innerText()).slice(0, 300);
  report.steps.candidateNonEmpty = report.steps.candidate.trim().length > 0;
  await page.screenshot({ path: path.join(SHOTS, 'live-translation-done-dark.png') });

  // Toggle theme: the card contrast must invert.
  await page.locator('[data-testid="editor-workspace"]').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press('Control+Shift+L').catch(() => undefined);
  await page.waitForTimeout(900);
  report.steps.sourceThemeAfterToggle = await page.getByTestId('live-translation-card').getAttribute('data-source-theme');
  report.steps.contrastAfterToggle = await page.getByTestId('live-translation-card').getAttribute('data-contrast');
  await page.screenshot({ path: path.join(SHOTS, 'live-translation-done-light.png') });

  // The AI Writing panel shares the same setting: opening it hides the floating
  // card (panel candidate takes over) and its switch must already be on.
  await page.getByTestId('editor-ai-writing').click();
  await page.getByTestId('ai-writing-panel').waitFor({ timeout: 8000 });
  await page.waitForTimeout(500);
  report.steps.panelRealtimeOn = await page.getByTestId('ai-writing-realtime-toggle').getAttribute('aria-checked');
  report.steps.cardWhilePanelOpen = await page.getByTestId('live-translation-card').count();
  await page.getByTestId('ai-writing-realtime-toggle').click();
  await page.waitForTimeout(400);
  report.steps.panelRealtimeOff = await page.getByTestId('ai-writing-realtime-toggle').getAttribute('aria-checked');
  await page.getByTestId('ai-writing-close').click();
  await page.waitForTimeout(500);
  report.steps.cardAfterToggleOff = await page.getByTestId('live-translation-card').count();
  report.steps.toolbarAfterToggleOff = await page.getByTestId('editor-live-translation').getAttribute('aria-pressed');
  report.steps.errors = errors.slice(0, 5);

  report.ok = report.steps.toggleVisible && report.steps.noCardBeforeToggle && report.steps.cardVisible
    && report.steps.contrastDark === 'light' && report.steps.sourceTheme === 'dark' && report.steps.cardIsEditorWidth
    && report.steps.errorCode === 'not-configured' && report.steps.settingsButton && report.steps.retryButton
    && report.steps.aiConfigPutStatus === 200 && report.steps.candidateNonEmpty
    && report.steps.sourceThemeAfterToggle === 'light' && report.steps.contrastAfterToggle === 'dark'
    && report.steps.panelRealtimeOn === 'true' && report.steps.cardWhilePanelOpen === 0
    && report.steps.panelRealtimeOff === 'false' && report.steps.cardAfterToggleOff === 0
    && report.steps.toolbarAfterToggleOff === 'false' && errors.length === 0;
  fs.writeFileSync(path.join(SHOTS, 'live-translation-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close(); browser = null;
  const reportIso = await finalizeIsolation({ stack, beforeSnapshot: before, requireSeedProjects: false });
  console.log('ISOLATION', reportIso.ok, JSON.stringify(reportIso.problems || []));
  process.exit(report.ok ? 0 : 1);
} finally {
  try { await browser?.close(); } catch {}
  try { await stack.stop(); } catch {}
  try { fs.writeFileSync(path.join(SHOTS, 'live-translation-smoke-stackdir.txt'), String(stack.dataDir || '')); } catch {}
}
