import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.CAPTURE_BASE_URL || 'http://127.0.0.1:4173';
const OUT = path.resolve('docs/screenshots');
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });

async function fresh(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(1600);
  return { ctx, page };
}

async function snap(page, name, wait = 500) {
  await page.mouse.move(760, 480);
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(OUT, name + '.png') });
  console.log('saved ' + name);
}

async function mod(page, id, testid, wait = 1500) {
  await page.getByTestId('activity-' + id).click();
  await page.getByTestId(testid).waitFor({ timeout: 10000 });
  await page.waitForTimeout(wait);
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
  await page.waitForTimeout(3800);
}

async function compileReal(page, timeout = 45000) {
  await page.getByTestId('compile-button').click();
  await page.getByTestId('compile-log-panel').waitFor({ timeout: 5000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="status-compile"]');
    return el && ['success', 'warning'].includes(el.getAttribute('data-status') || '');
  }, null, { timeout });
  await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 15000 });
  await page.waitForTimeout(4200);
  await page.mouse.move(760, 420);
  await page.waitForTimeout(400);
}

/* ---------- A. 1920 dark ZH: real compile + Problems ---------- */
{
  const { ctx, page } = await fresh(1920, 1080);
  await resetDemo(page);
  await mod(page, 'editor', 'editor-workspace', 0);
  await page.locator('.monaco-editor').waitFor({ timeout: 15000 });
  await page.waitForTimeout(3400);
  await compileReal(page);
  await snap(page, 'editor-real', 700);
  await page.getByTestId('compile-tab-problems').click();
  await page.waitForTimeout(900);
  await snap(page, 'editor-problems', 500);
  await ctx.close();
}

/* ---------- B. 1440 dark ZH: editor error flow + all modules ---------- */
{
  const { ctx, page } = await fresh(1440, 900);
  await mod(page, 'editor', 'editor-workspace', 0);
  await page.locator('.monaco-editor').waitFor({ timeout: 15000 });
  await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 15000 });
  await page.waitForTimeout(3600);
  await page.getByTestId('editor-table').click();
  await page.getByTestId('smart-table').waitFor({ timeout: 6000 });
  await page.waitForTimeout(900);
  await snap(page, 'smart-table', 500);
  await page.getByTestId('editor-layout').click();
  await page.getByTestId('layout-studio').waitFor({ timeout: 5000 });
  await page.waitForTimeout(900);
  await snap(page, 'layout-studio', 500);
  // Error flow: inject a bad macro before end{document} and compile.
  await page.getByTestId('sidebar-file-doc-geo-main').click();
  await page.waitForTimeout(800);
  await page.getByTestId('editor-find').click();
  await page.waitForTimeout(350);
  await page.getByTestId('find-input').fill('\\end{document}');
  await page.waitForTimeout(450);
  await page.getByTestId('find-next').click();
  await page.waitForTimeout(350);
  await page.getByTestId('find-close').click();
  await page.waitForTimeout(350);
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('\\badmacro\n');
  await page.waitForTimeout(1300);
  await page.getByTestId('compile-button').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="status-compile"]')?.getAttribute('data-status') === 'error', null, { timeout: 30000 });
  await page.waitForTimeout(4200);
  await page.mouse.move(760, 420);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, 'editor-diagnostics.png') });
  console.log('saved editor-diagnostics');
  await resetDemo(page);

  await mod(page, 'literature', 'literature-workspace', 1700);
  await snap(page, 'literature');
  await mod(page, 'experiment', 'experiment-workspace', 1600);
  await snap(page, 'experiment');
  await mod(page, 'figure', 'figure-workspace', 1700);
  await page.getByTestId('figure-asset-fig-pareto').click();
  await page.waitForTimeout(900);
  await snap(page, 'figure', 500);
  await mod(page, 'venue', 'venue-workspace', 1700);
  await snap(page, 'venue');
  await page.getByTestId('venue-card-conf-cvpr').click();
  await page.getByTestId('venue-detail').waitFor({ timeout: 4000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, 'venue-detail.png') });
  console.log('saved venue-detail');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  await mod(page, 'review', 'review-workspace', 1700);
  await snap(page, 'review');
  await mod(page, 'settings', 'settings-workspace', 1700);
  await snap(page, 'settings');
  await page.getByTestId('settings-nav-latex').click();
  await page.waitForTimeout(1400);
  await snap(page, 'settings-latex', 500);
  await mod(page, 'dashboard', 'dashboard', 1400);
  await page.getByTestId('dashboard-import-latex').click();
  await page.getByTestId('import-project-name').waitFor({ timeout: 4000 });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, 'import-dialog.png') });
  console.log('saved import-dialog');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.mouse.move(760, 480);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, 'dashboard-dark.png') });
  console.log('saved dashboard-dark');
  await ctx.close();
}

/* ---------- C. 1440 light EN ---------- */
{
  const { ctx, page } = await fresh(1440, 900);
  await mod(page, 'settings', 'settings-workspace', 1300);
  await page.getByTestId('settings-theme-light').click();
  await page.waitForTimeout(500);
  await page.getByTestId('settings-locale-en').click();
  await page.waitForTimeout(700);
  await snap(page, 'settings-en', 600);
  await mod(page, 'dashboard', 'dashboard', 1500);
  await snap(page, 'dashboard-light-en', 700);
  await mod(page, 'editor', 'editor-workspace', 0);
  await page.locator('.monaco-editor').waitFor({ timeout: 15000 });
  await page.waitForTimeout(3200);
  await compileReal(page);
  await page.getByTestId('compile-tab-problems').click().catch(() => undefined);
  await page.waitForTimeout(400);
  await page.getByTestId('compile-tab-log').click().catch(() => undefined);
  await page.waitForTimeout(500);
  await snap(page, 'editor-light', 600);
  await ctx.close();
}

/* ---------- D. 1280 dark ZH ---------- */
{
  const { ctx, page } = await fresh(1280, 800);
  await snap(page, 'dashboard-1280', 700);
  await ctx.close();
}

await browser.close();
console.log('DONE');
