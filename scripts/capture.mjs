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
const OUT = process.env.CAPTURE_OUT_DIR ? path.resolve(process.env.CAPTURE_OUT_DIR) : path.join(ROOT, 'docs', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
let BASE = '';
let browser = null;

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

async function runCapture() {
  browser = await chromium.launch({ channel: 'msedge', headless: true });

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

  /* ---------- E. V0.3 visual layout: PDF layout mode, trial, diff,
     promoted apply and source-backed Smart Table editor ---------- */
  {
    const { ctx, page } = await fresh(1440, 900);
    await mod(page, 'editor', 'editor-workspace', 0);
    await page.locator('.monaco-editor').waitFor({ timeout: 15000 });
    await page.waitForTimeout(3200);
    await compileReal(page);
    await page.getByTestId('editor-layout-edit').click();
    await page.getByTestId('layout-inspector').waitFor({ timeout: 10000 });
    await page.waitForTimeout(2800);
    await page.getByTestId('layout-object-item-fig-label-fig-overview').click();
    await page.waitForTimeout(1000);
    // GeoAnchor figures/tables live on pages 3–4; bring the selected object's
    // page into view so the real PDF overlays are visible in the screenshots.
    for (let step = 0; step < 2; step += 1) {
      await page.getByTestId('pdf-page-next').click();
      await page.waitForTimeout(800);
    }
    await page.waitForTimeout(1400);
    await snap(page, 'v03-layout-mode', 700);

    await page.getByTestId('layout-width-input').fill('0.8\\linewidth');
    await page.waitForTimeout(1300);
    await snap(page, 'v03-layout-draft', 500);

    await page.getByTestId('layout-trial').click();
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="layout-validation"]') || !!document.querySelector('[data-testid="layout-trial-error"]'),
      null,
      { timeout: 75000 },
    );
    await page.waitForTimeout(2800);
    await page.mouse.move(660, 380);
    await snap(page, 'v03-trial-candidate', 600);

    await page.getByTestId('layout-diff-open').click();
    await page.getByTestId('layout-diff-modal').waitFor({ timeout: 6000 });
    await page.waitForTimeout(800);
    await snap(page, 'v03-source-diff', 500);
    await page.getByTestId('layout-diff-close').click();
    await page.waitForTimeout(600);

    const applyBtn = page.getByTestId('layout-apply');
    if (!(await applyBtn.isDisabled().catch(() => true))) {
      await applyBtn.click();
      await page.waitForTimeout(700);
      if (await page.getByTestId('layout-apply-confirm').count()) {
        await page.getByTestId('layout-apply-confirm').click();
      }
      await page
        .waitForFunction(
          () => {
            const w = document.querySelector('[data-testid="layout-width-input"]');
            const undo = document.querySelector('[data-testid="layout-undo"]');
            return w && w.value.includes('0.8') && undo && !undo.disabled && !document.querySelector('[data-testid="pdf-candidate-badge"]');
          },
          null,
          { timeout: 30000 },
        )
        .catch(() => undefined);
      await page.waitForTimeout(2600);
      await snap(page, 'v03-applied-promoted', 600);

      // Source-backed Smart Table editor for the mapped standard table.
      const tableItem = page.getByTestId('layout-object-item-tab-label-tab-main-results');
      if (await tableItem.count()) {
        await tableItem.click();
        await page.waitForTimeout(1400);
        const openTable = page.getByTestId('layout-open-table');
        if (await openTable.isEnabled().catch(() => false)) {
          await openTable.click();
          await page.getByTestId('source-table-editor').waitFor({ timeout: 10000 });
          await page.waitForTimeout(1200);
          await snap(page, 'v03-source-table-editor', 600);
          await page.getByTestId('source-table-close').click().catch(() => undefined);
          await page.waitForTimeout(500);
        }
      }
    }
    await ctx.close();
  }
}

async function main() {
  const startedAt = Date.now();
  const keep = isKeepEnabled();
  const legacyBaseUrl = (process.env.CAPTURE_BASE_URL || '').trim().replace(/\/+$/, '');
  const isolated = !legacyBaseUrl;
  let stack = null;
  let beforeSnapshot = null;
  let report = null;
  let runError = null;
  let verificationError = null;
  let exitCode = 0;

  console.log('\n=== EasyTex capture — ' + (isolated ? 'isolated temporary stack' : 'legacy CAPTURE_BASE_URL') + ' ===');
  console.log('Screenshots output: ' + OUT);

  if (!isolated) {
    BASE = legacyBaseUrl;
    console.log('CAPTURE_BASE_URL is set -> using ' + BASE);
    console.log("Legacy mode: no isolated stack; capture's reset-demo steps will modify that server's data dir (typically repo .eastex).");
    console.log('Unset CAPTURE_BASE_URL to capture from an isolated temporary data dir on dedicated ports.');
  } else {
    if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
      console.error('dist/index.html is missing; run "npm run build" before capture.');
      return 1;
    }
    beforeSnapshot = snapshotDir(REPO_DATA_DIR);
    console.log('Repo data snapshot before: ' + summarizeSnapshot(beforeSnapshot));
    try {
      stack = await startIsolatedStack({ keep, build: false, requireSeedProjects: true });
      BASE = stack.baseUrl;
    } catch (error) {
      console.error('\n[CAPTURE] failed to start isolated stack: ' + (error && error.message ? error.message : error));
      const after = snapshotDir(REPO_DATA_DIR);
      const changed = beforeSnapshot.fingerprint !== after.fingerprint;
      console.error('Repo data snapshot after failed startup: ' + summarizeSnapshot(after) + (changed ? ' [CHANGED]' : ' [unchanged]'));
      console.error('Total elapsed: ' + formatDuration(Date.now() - startedAt));
      return 1;
    }
  }

  const stackStartupMs = stack ? stack.timings.totalStartupMs || 0 : 0;

  try {
    await runCapture();
    console.log('DONE');
  } catch (error) {
    runError = error;
    exitCode = 1;
    console.error('\n[CAPTURE] capture error: ' + (error && error.stack ? error.stack : error));
  } finally {
    try {
      if (browser) {
        await browser.close().catch(() => undefined);
        browser = null;
      }
    } catch { /* ignore */ }
    const elapsed = Date.now() - startedAt;

    if (isolated && stack) {
      try {
        report = await finalizeIsolation({ stack, beforeSnapshot, requireSeedProjects: !runError });
        if (!report.ok) {
          verificationError = new Error('Isolation verification failed:\n' + report.problems.map((p) => '  - ' + p).join('\n'));
          exitCode = 1;
        }
      } catch (error) {
        verificationError = error;
        exitCode = 1;
        console.error('[CAPTURE] isolation finalization error: ' + (error && error.stack ? error.stack : error));
      }
    }

    console.log('\n============================================');
    if (isolated && stack && report) {
      console.log('=== Isolation verification ===');
      console.log(formatIsolationReport({ stack, beforeSnapshot, report }));
      console.log('  repo .eastex unchanged: ' + (report.changes.length === 0 ? 'YES' : 'NO'));
      if (report.kept) console.log('  temp dir kept (E2E_KEEP=1): ' + stack.tempRoot + ' (preview log: ' + stack.logPath + ')');
      if (report.ok) {
        console.log('ISOLATION RESULT: PASS — ' + (report.kept ? 'temp data used, temp dir KEPT by E2E_KEEP=1' : 'temp data used and cleaned') + '; repo .eastex untouched');
      } else {
        console.log('ISOLATION RESULT: FAIL\n' + report.problems.map((p) => '  - ' + p).join('\n'));
      }
    } else if (isolated && stack && !report) {
      console.log('ISOLATION RESULT: FAIL — isolation verification did not complete');
    } else if (!isolated) {
      console.log('Isolation: skipped (legacy CAPTURE_BASE_URL mode: ' + BASE + ')');
    }
    if (runError) console.log('\nCapture error:\n' + (runError.stack || runError));
    if (verificationError) console.log('\n' + verificationError.message);
    console.log('\nTotal elapsed: ' + formatDuration(elapsed) + (stack ? ' (stack startup ' + formatDuration(stackStartupMs) + ')' : ''));
  }

  return exitCode;
}

main()
  .then((code) => { process.exitCode = code; process.exit(code); })
  .catch((error) => {
    console.error('[CAPTURE] fatal failure: ' + (error && error.stack ? error.stack : error));
    process.exit(1);
  });
