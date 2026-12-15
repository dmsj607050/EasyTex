import fs from 'node:fs';
import path from 'node:path';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertIncludes(text, needle, label) {
  const hay = String(text ?? '');
  if (!hay.includes(needle)) {
    throw new Error((label || 'text') + ' missing "' + needle + '" (got: ' + hay.slice(0, 180).replace(/\n/g, ' | ') + ')');
  }
}

export async function runV02Suites(ctx) {
  const { browser, check, freshContext, resetDemoViaSettings, serviceJson, readStore, goModule, SHOTS } = ctx;

  /* ============================ SUITE 7 — Project filesystem ============================ */
  console.log('\n[7/8] Project filesystem: reset, CRUD, export ZIP, asset preview');
  {
    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    await resetDemoViaSettings(page);
    await check('reset demo restores pristine seed files and clears build cache', async () => {
      const files = await serviceJson(page, '/api/fs/projects/proj-geoanchor/files?text=1');
      assert(files.status === 200, 'files status ' + files.status);
      const list = files.data.files || [];
      const paths = list.map((f) => f.path);
      for (const p of ['main.tex', 'references.bib', 'README.md', 'figures/architecture.pdf', 'figures/qualitative.pdf', 'tables/main_results.tex', 'figures/architecture.tex', 'figures/qualitative.tex']) {
        assert(paths.includes(p), 'missing seed file ' + p);
      }
      assert(!paths.some((p) => p.includes('e2e')), 'temp e2e file remained: ' + paths.filter((p) => p.includes('e2e')).join(','));
      const main = list.find((f) => f.path === 'main.tex');
      assertIncludes(main.text, 'GeoAnchor (ViT-L/14) & 52.3 & 83.7', 'restored main.tex');
      assert(!main.text.includes('\\textbf{55.5}'), 'seed main.tex still contains inserted Smart Table data');
      assert(!main.text.includes('E2E_REPLACED') && !main.text.includes('VISUAL_E2E') && !main.text.includes('\\badmacro'), 'seed main.tex still contains E2E edits');
      const latest = await serviceJson(page, '/api/compile/projects/proj-geoanchor/latest');
      assert(latest.data.available === false, 'build cache not cleared by reset');
    });
    await goModule(page, 'editor', 'editor-workspace', 0);
    await page.locator('.monaco-editor').waitFor({ timeout: 15000 });
    await page.waitForTimeout(3200);
    await check('file explorer shows nested tree, main/generated badges, assets and local storage status', async () => {
      await page.getByTestId('sidebar-files').waitFor({ timeout: 5000 });
      assert(await page.getByTestId('sidebar-folder-figures').isVisible(), 'figures folder missing');
      assert(await page.getByTestId('sidebar-folder-tables').isVisible(), 'tables folder missing');
      assert(await page.getByTestId('sidebar-asset-figures/architecture.pdf').isVisible(), 'PDF asset row missing');
      assert((await page.getByTestId('file-main-badge-doc-geo-main').count()) > 0, 'main badge missing');
      assert((await page.getByTestId('file-generated-badge-doc-geo-table').count()) > 0, 'generated mirror badge missing');
      assertIncludes(await page.getByTestId('file-storage-badge').innerText(), '本地', 'storage badge');
      await page.waitForTimeout(700);
      assertIncludes(await page.getByTestId('file-sync-status').innerText(), '已保存', 'sync status');
    });
    let newDocId = '';
    await check('new file modal creates nested file on disk and in store', async () => {
      await page.getByTestId('file-new').click();
      await page.getByTestId('file-new-modal').waitFor({ timeout: 4000 });
      await page.getByTestId('file-new-path').fill('sections/e2e-note.tex');
      await page.getByTestId('file-new-submit').click();
      await page.waitForFunction(() => {
        const s = JSON.parse(localStorage.getItem('eastex.project.v1') || 'null')?.state;
        return s && s.documents.some((d) => d.path === 'sections/e2e-note.tex');
      }, null, { timeout: 8000 });
      const store = await readStore(page, 'eastex.project.v1');
      const doc = store.documents.find((d) => d.path === 'sections/e2e-note.tex');
      newDocId = doc.id;
      assertIncludes(doc.content, 'e2e-note.tex', 'new file content');
      await page.getByTestId('sidebar-file-' + newDocId).waitFor({ timeout: 5000 });
      const fsFiles = await serviceJson(page, '/api/fs/projects/proj-geoanchor/files');
      assert(fsFiles.data.files.some((f) => f.path === 'sections/e2e-note.tex'), 'new file missing on disk');
    });
    await check('rename/move file updates path, tree, tabs and disk', async () => {
      await page.getByTestId('file-menu-' + newDocId).click();
      await page.getByTestId('file-action-rename-' + newDocId).click();
      await page.getByTestId('file-rename-modal').waitFor({ timeout: 4000 });
      await page.getByTestId('file-rename-path').fill('sections/e2e-moved.tex');
      await page.getByTestId('file-rename-submit').click();
      await page.waitForFunction(() => {
        const s = JSON.parse(localStorage.getItem('eastex.project.v1') || 'null')?.state;
        return s && s.documents.some((d) => d.path === 'sections/e2e-moved.tex');
      }, null, { timeout: 8000 });
      const store = await readStore(page, 'eastex.project.v1');
      assert(!store.documents.some((d) => d.path === 'sections/e2e-note.tex'), 'old path still in store');
      await page.waitForTimeout(500);
      assertIncludes(await page.getByTestId('sidebar-file-' + newDocId).innerText(), 'e2e-moved.tex', 'tree after rename');
      const fsFiles = await serviceJson(page, '/api/fs/projects/proj-geoanchor/files');
      const paths = fsFiles.data.files.map((f) => f.path);
      assert(paths.includes('sections/e2e-moved.tex'), 'renamed file missing on disk');
      assert(!paths.includes('sections/e2e-note.tex'), 'old file still on disk');
    });
    await check('set main entry manually and restore main.tex', async () => {
      await page.getByTestId('file-menu-' + newDocId).click();
      await page.getByTestId('file-action-main-' + newDocId).click();
      await page.waitForTimeout(1000);
      let store = await readStore(page, 'eastex.project.v1');
      assert(store.projects.find((p) => p.id === 'proj-geoanchor').mainFile === 'sections/e2e-moved.tex', 'mainFile not updated');
      assert((await page.getByTestId('file-main-badge-' + newDocId).count()) > 0, 'main badge not moved');
      await page.getByTestId('file-menu-doc-geo-main').click();
      await page.getByTestId('file-action-main-doc-geo-main').click();
      await page.waitForTimeout(1000);
      store = await readStore(page, 'eastex.project.v1');
      assert(store.projects.find((p) => p.id === 'proj-geoanchor').mainFile === 'main.tex', 'mainFile not restored');
      assert((await page.getByTestId('file-main-badge-doc-geo-main').count()) > 0, 'main badge not restored');
    });
    await check('delete file removes it from tree, store and disk', async () => {
      await page.getByTestId('file-menu-' + newDocId).click();
      await page.getByTestId('file-action-delete-' + newDocId).click();
      await page.getByTestId('file-delete-modal').waitFor({ timeout: 4000 });
      assertIncludes(await page.getByTestId('file-delete-path').innerText(), 'e2e-moved.tex', 'delete modal path');
      await page.getByTestId('file-delete-confirm').click();
      await page.waitForFunction(() => {
        const s = JSON.parse(localStorage.getItem('eastex.project.v1') || 'null')?.state;
        return s && !s.documents.some((d) => d.path === 'sections/e2e-moved.tex');
      }, null, { timeout: 8000 });
      await page.waitForTimeout(600);
      assert((await page.getByTestId('sidebar-file-' + newDocId).count()) === 0, 'deleted row still visible');
      const fsFiles = await serviceJson(page, '/api/fs/projects/proj-geoanchor/files');
      assert(!fsFiles.data.files.some((f) => f.path === 'sections/e2e-moved.tex'), 'deleted file still on disk');
    });
    await check('asset preview opens PDF and downloads it', async () => {
      await page.getByTestId('sidebar-asset-figures/architecture.pdf').click();
      await page.getByTestId('asset-preview-modal').waitFor({ timeout: 6000 });
      await page.getByTestId('asset-preview-frame').waitFor({ timeout: 9000 });
      assert(await page.getByTestId('asset-preview-frame').isVisible(), 'asset preview frame not visible');
      const dlPromise = page.waitForEvent('download', { timeout: 9000 });
      await page.getByTestId('asset-preview-download').click();
      const dl = await dlPromise;
      assert(/\.pdf$/i.test(dl.suggestedFilename()), 'asset download not pdf: ' + dl.suggestedFilename());
      await page.getByTestId('asset-preview-close').click();
      await page.waitForTimeout(500);
    });
    await check('export project ZIP downloads complete nested project', async () => {
      const dlPromise = page.waitForEvent('download', { timeout: 12000 });
      await page.getByTestId('file-export-zip').click();
      const dl = await dlPromise;
      assert(/\.zip$/i.test(dl.suggestedFilename()), 'export filename not zip: ' + dl.suggestedFilename());
      const zipPath = path.join(SHOTS, 'exported-project.zip');
      await dl.saveAs(zipPath);
      const entries = unzipSync(new Uint8Array(fs.readFileSync(zipPath)));
      const names = Object.keys(entries);
      for (const name of ['main.tex', 'references.bib', 'README.md', 'figures/architecture.pdf', 'figures/qualitative.pdf', 'tables/main_results.tex', 'figures/architecture.tex']) {
        assert(names.includes(name), 'export missing ' + name);
      }
      assert(!names.some((n) => n.includes('e2e-moved')), 'deleted file exported');
      const mainText = strFromU8(entries['main.tex']);
      assertIncludes(mainText, '\\begin{table*}', 'exported main.tex');
      assertIncludes(mainText, '\\begin{document}', 'exported main.tex');
      console.log('    exported entries:', names.length);
    });
    await check('no console errors during file explorer suite', async () => assert(errors.length === 0, errors.slice(0, 4).join(' || ')));
    await browserCtx.close();
  }

  /* ============================ SUITE 8 — ZIP import, trust, auto-compile, env ============================ */
  console.log('\n[8/8] ZIP import, trust-gated compile, auto-compile, TeX environment & cache');
  {
    const fixtureRoot = path.resolve('scripts/fixtures/e2e-import/imported-paper');
    const zipEntries = {};
    const addDir = (dir, prefix) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        const rel = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.isDirectory()) addDir(abs, rel);
        else zipEntries['imported-paper/' + rel] = new Uint8Array(fs.readFileSync(abs));
      }
    };
    addDir(fixtureRoot, '');
    const importZipPath = path.join(SHOTS, 'imported-paper-fixture.zip');
    fs.writeFileSync(importZipPath, Buffer.from(zipSync(zipEntries, { level: 6 })));

    const { ctx: browserCtx, page, errors } = await freshContext(browser);
    let projectId = '';
    await check('ZIP import preserves nested folders and detects main entry', async () => {
      await page.getByTestId('dashboard-import-latex').click();
      await page.getByTestId('import-project-name').waitFor({ timeout: 5000 });
      await page.getByTestId('import-zip-input').setInputFiles(importZipPath);
      await page.getByTestId('import-file-list').waitFor({ timeout: 7000 });
      await page.waitForTimeout(700);
      const listText = await page.getByTestId('import-file-list').innerText();
      for (const needle of ['main.tex', 'sections/body.tex', 'figures/diagram.pdf', 'notes/readme.md']) assertIncludes(listText, needle, 'import file list');
      await page.getByTestId('import-project-name').fill('E2E Imported Zip');
      await page.getByTestId('import-submit').click();
      await page.getByTestId('editor-workspace').waitFor({ timeout: 12000 });
      await page.locator('.monaco-editor').waitFor({ timeout: 15000 });
      await page.waitForTimeout(3500);
      const store = await readStore(page, 'eastex.project.v1');
      const proj = store.projects.find((p) => p.name === 'E2E Imported Zip');
      assert(proj, 'imported project not in store');
      projectId = proj.id;
      assert(proj.mainFile === 'main.tex', 'main entry not detected: ' + proj.mainFile);
      assert(proj.origin === 'imported' && proj.trust === 'untrusted', 'imported project should start untrusted');
      const paths = store.documents.filter((d) => d.projectId === projectId).map((d) => d.path);
      for (const p of ['main.tex', 'sections/body.tex', 'references.bib', 'notes/readme.md']) assert(paths.includes(p), 'missing imported doc ' + p);
      assert(store.fileAssets.some((a) => a.projectId === projectId && a.path === 'figures/diagram.pdf'), 'imported PDF asset missing');
      const bodyDoc = store.documents.find((d) => d.projectId === projectId && d.path === 'sections/body.tex');
      await page.getByTestId('sidebar-file-' + bodyDoc.id).waitFor({ timeout: 6000 });
      await page.getByTestId('sidebar-folder-sections').waitFor({ timeout: 4000 });
      await page.getByTestId('sidebar-asset-figures/diagram.pdf').waitFor({ timeout: 4000 });
      assertIncludes(await page.getByTestId('project-switcher').innerText(), 'E2E Imported Zip', 'project switcher');
      const fsFiles = await serviceJson(page, '/api/fs/projects/' + projectId + '/files');
      assert(fsFiles.data.files.some((f) => f.path === 'sections/body.tex') && fsFiles.data.files.some((f) => f.path === 'figures/diagram.pdf'), 'imported files missing on disk');
    });
    await check('untrusted project compile asks for trust, then builds real PDF with citations & image', async () => {
      await page.getByTestId('compile-button').click();
      await page.getByTestId('trust-compile-modal').waitFor({ timeout: 5000 });
      let store = await readStore(page, 'eastex.project.v1');
      assert(store.projects.find((p) => p.id === projectId).trust === 'untrusted', 'project trusted before confirmation');
      assert((await page.getByTestId('compile-log-panel').count()) === 0, 'compile started before trust confirmation');
      await page.getByTestId('trust-compile-confirm').click();
      await page.getByTestId('compile-log-panel').waitFor({ timeout: 5000 });
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="status-compile"]');
        return el && ['success', 'warning'].includes(el.getAttribute('data-status') || '');
      }, null, { timeout: 45000 });
      const status = await page.getByTestId('status-compile').getAttribute('data-status');
      assert(['success', 'warning'].includes(status), 'imported compile status ' + status);
      await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 12000 });
      await page.waitForTimeout(3400);
      const pdfText = await page.getByTestId('real-pdf-viewer').innerText();
      assertIncludes(pdfText, 'Imported Real Compile Test', 'PDF title');
      assertIncludes(pdfText, 'Knuth', 'PDF bibliography');
      assertIncludes(pdfText, 'Imported Body', 'PDF included section');
      store = await readStore(page, 'eastex.project.v1');
      assert(store.projects.find((p) => p.id === projectId).trust === 'trusted', 'project not marked trusted after confirmation');
      await page.mouse.move(720, 430);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(SHOTS, 'imported-real-compiled.png') });
      console.log('    imported compile status:', status);
    });
    await check('auto-compile after save is debounced and refreshes the PDF', async () => {
      await goModule(page, 'settings', 'settings-workspace', 1200);
      await page.getByTestId('settings-nav-latex').click();
      await page.waitForTimeout(800);
      await page.getByTestId('settings-latex-auto-compile').click();
      await page.waitForTimeout(400);
      await page.getByTestId('settings-latex-auto-delay').fill('500');
      await page.waitForTimeout(600);
      const settingsStore = await readStore(page, 'eastex.app.v1');
      assert(settingsStore.settings.latex.autoCompile === true, 'auto compile not enabled');
      await goModule(page, 'editor', 'editor-workspace', 0);
      await page.locator('.monaco-editor').waitFor({ timeout: 12000 });
      await page.waitForTimeout(2400);
      const doc = (await readStore(page, 'eastex.project.v1')).documents.find((d) => d.projectId === projectId && d.path === 'main.tex');
      await page.getByTestId('sidebar-file-' + doc.id).click();
      await page.waitForTimeout(1000);
      const latestBefore = await serviceJson(page, '/api/compile/projects/' + projectId + '/latest');
      const prevJob = latestBefore.data.result?.jobId;
      assert(prevJob, 'no previous job before auto-compile test');
      await page.getByTestId('editor-find').click();
      await page.waitForTimeout(400);
      await page.getByTestId('find-input').fill('Imported Real Compile Test');
      await page.waitForTimeout(450);
      await page.getByTestId('find-replace-input').fill('Imported Auto Compiled Paper');
      await page.getByTestId('find-replace-all').click();
      await page.waitForTimeout(600);
      await page.getByTestId('find-close').click();
      await page.waitForTimeout(900);
      let newJob = '';
      const startedAt = Date.now();
      while (Date.now() - startedAt < 40000) {
        const latest = await serviceJson(page, '/api/compile/projects/' + projectId + '/latest');
        const jobId = latest.data.result?.jobId;
        if (jobId && jobId !== prevJob) {
          newJob = jobId;
          break;
        }
        await page.waitForTimeout(700);
      }
      assert(newJob, 'auto compile did not start within 40s');
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="status-compile"]');
        return el && ['success', 'warning'].includes(el.getAttribute('data-status') || '');
      }, null, { timeout: 20000 });
      await page.getByTestId('real-pdf-viewer').waitFor({ timeout: 12000 });
      await page.waitForTimeout(3400);
      const pdfText = await page.getByTestId('real-pdf-viewer').innerText();
      assertIncludes(pdfText, 'Imported Auto Compiled Paper', 'auto-compiled PDF title');
      console.log('    auto-compiled job:', newJob);
    });
    await check('settings shows real TeX environment and cleans build cache', async () => {
      await goModule(page, 'settings', 'settings-workspace', 1200);
      await page.getByTestId('settings-nav-latex').click();
      await page.waitForTimeout(1000);
      const statusText = await page.getByTestId('settings-latex-status').innerText();
      assertIncludes(statusText, 'TeX Live 2025', 'detected distribution');
      assertIncludes(statusText, 'XeLaTeX', 'engine label');
      assertIncludes(statusText, '强制禁用', 'shell escape policy');
      for (const tool of ['latexmk', 'pdflatex', 'xelatex', 'lualatex', 'bibtex', 'biber', 'synctex']) {
        assert((await page.getByTestId('settings-latex-tool-' + tool).count()) > 0, 'missing tool row ' + tool);
      }
      assert((await page.getByTestId('settings-latex-shell-escape').getAttribute('aria-checked')) === 'false', 'shell escape switch not off');
      await page.mouse.move(720, 430);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(SHOTS, 'settings-latex-real.png') });
      await page.getByTestId('settings-latex-clean-cache').click();
      await page.waitForTimeout(2000);
      const latest = await serviceJson(page, '/api/compile/projects/' + projectId + '/latest');
      assert(latest.data.available === false, 'build cache not cleared');
    });
    await check('reset demo removes imported project files and restores pristine seed', async () => {
      await resetDemoViaSettings(page);
      const store = await readStore(page, 'eastex.project.v1');
      assert(store.projects.length === 3, 'projects after reset: ' + store.projects.length);
      assert(!store.projects.some((p) => p.id === projectId), 'imported project still in store');
      const importedFiles = await serviceJson(page, '/api/fs/projects/' + projectId + '/files');
      assert((importedFiles.data.files || []).length === 0, 'imported project files not removed from disk');
      const geoFiles = await serviceJson(page, '/api/fs/projects/proj-geoanchor/files?text=1');
      const main = (geoFiles.data.files || []).find((f) => f.path === 'main.tex');
      assertIncludes(main?.text || '', 'GeoAnchor (ViT-L/14) & 52.3 & 83.7', 'pristine seed after reset');
      assert(!(main?.text || '').includes('\\textbf{55.5}'), 'seed main.tex still contains inserted Smart Table data after reset');
      const latest = await serviceJson(page, '/api/compile/projects/proj-geoanchor/latest');
      assert(latest.data.available === false, 'geo build cache remained after final reset');
    });
    await check('no console errors during V0.2 import/auto-compile suite', async () => assert(errors.length === 0, errors.slice(0, 4).join(' || ')));
    await browserCtx.close();
  }
}
