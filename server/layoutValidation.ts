import type { CompileStatus, LatexDiagnostic } from '../shared/contracts';
import type {
  DocumentObjectMap,
  LayoutIntent,
  LayoutValidationReport,
  MappedFloatGeometry,
  ObjectGeometrySummary,
  PdfColumnLayout,
  SourceVersion,
  TableEditSummary,
  TemplateProfile,
  TextEditSummary,
  ValidationCheck,
  ValidationStatus,
} from '../shared/visualContracts';
import { checkProtectedContent, compileFixProtectionOptions, type ProtectionCheckOptions } from '../shared/latexProtection';

export interface PdfTextRun {
  str: string;
  fontName: string;
  page: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface LayoutValidationInput {
  projectId: string;
  baseJobId: string;
  baseFingerprint: SourceVersion;
  candidateFingerprint: SourceVersion;
  baselineMap: DocumentObjectMap;
  candidateMap: DocumentObjectMap;
  baselinePageCount: number;
  candidatePageCount: number;
  baselineDiagnostics: LatexDiagnostic[];
  candidateDiagnostics: LatexDiagnostic[];
  candidateStatus: CompileStatus;
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  textEdit?: TextEditSummary | null;
  candidatePdfText?: string;
  baselinePdfText?: string;
  candidateTextItems?: PdfTextRun[];
  baselineTextItems?: PdfTextRun[];
  baselineSources?: Record<string, string>;
  candidateSources?: Record<string, string>;
  generatedAt?: string;
}

const EPS = 0.75;

function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function diagKey(d: LatexDiagnostic): string {
  return [d.severity, d.category, d.message, d.file ?? '', d.line ?? '', d.raw.slice(0, 120)].join('|');
}

function newDiagnostics(before: LatexDiagnostic[], after: LatexDiagnostic[]): LatexDiagnostic[] {
  const seen = new Set(before.map(diagKey));
  return after.filter((d) => !seen.has(diagKey(d)));
}

function summaryOf(obj: MappedFloatGeometry | null | undefined, pageCount: number): ObjectGeometrySummary | null {
  if (!obj || !obj.mapped) return null;
  return {
    objectId: obj.objectId,
    ...(obj.label ? { label: obj.label } : {}),
    type: obj.type,
    envName: obj.envName,
    placement: obj.placement,
    page: obj.page,
    rect: obj.rect,
    ...(obj.bodyRect
      ? { bodyWidth: obj.bodyRect.width, bodyHeight: obj.bodyRect.height }
      : { bodyWidth: obj.measured.bodyWidth, bodyHeight: obj.measured.bodyHeight }),
    ...(obj.captionRect ? { captionWidth: obj.captionRect.width } : obj.measured.captionWidth !== undefined ? { captionWidth: obj.measured.captionWidth } : {}),
    ...(obj.measured.widthRatio !== undefined ? { widthRatio: obj.measured.widthRatio } : {}),
    column: obj.column,
    sourceFile: obj.sourceFile,
    sourceLine: obj.sourceRange.startLine,
    confidence: obj.confidence,
    pageCount,
  };
}

function findObject(
  map: DocumentObjectMap,
  objectId: string,
  hints?: { label?: string; type?: 'figure' | 'table'; captionText?: string; captionRaw?: string },
): MappedFloatGeometry | null {
  const direct = map.objects.find((item) => item.objectId === objectId);
  if (direct) return direct;
  if (hints?.label) {
    const byLabel = map.objects.find((item) => item.label && item.label === hints.label);
    if (byLabel) return byLabel;
  }
  // Caption fallback for objects without labels (e.g. caption edited in this trial).
  if (hints?.type && hints?.captionRaw) {
    const wanted = normalizeSpace(hints.captionRaw);
    const byCaption = map.objects.find((item) => item.type === hints.type && item.captionRaw && normalizeSpace(item.captionRaw) === wanted);
    if (byCaption) return byCaption;
  }
  if (hints?.type && hints?.captionText) {
    const wanted = normalizeSpace(hints.captionText);
    const byCaption = map.objects.find((item) => item.type === hints.type && item.captionText && normalizeSpace(item.captionText) === wanted);
    if (byCaption) return byCaption;
  }
  return null;
}

function targetInModel(map: DocumentObjectMap, objectId: string, hints?: { label?: string; type?: 'figure' | 'table' }): boolean {
  const model = map.model;
  if (!model) return false;
  return model.objects.some(
    (obj) => obj.id === objectId || (hints?.label ? obj.label?.name === hints.label : false) || (hints?.type ? obj.type === hints.type && !hints?.label && objectId.includes('#' + obj.ordinal) : false),
  );
}

function checkTemplate(intent: LayoutIntent, template: TemplateProfile, before: MappedFloatGeometry | null): string[] {
  const violations: string[] = [];
  if (intent.layout === 'double' && !template.allowStar) {
    violations.push('Template "' + template.name + '" does not allow starred (double-column) floats.');
  }
  if (intent.placement !== null) {
    if (!template.allowPlacementChange) {
      violations.push('Template "' + template.name + '" does not allow changing float placement.');
    } else if (intent.placement !== '') {
      const raw = intent.placement.replace(/^\[|\]$/g, '');
      const tokens = raw.split('').filter((ch) => ch.trim().length > 0);
      if (tokens.includes('H')) {
        violations.push('Placement [H] is never generated by EasyTex (it violates normal LaTeX float behaviour).');
      }
      const unknown = tokens.filter((token) => !['t', 'b', 'h', 'p', '!'].includes(token));
      if (unknown.length) violations.push('Unsupported placement token(s): ' + unknown.join(', '));
      const disallowed = tokens.filter((token) => token !== '!' && !template.allowedPlacements.includes(raw) && !template.allowedPlacements.includes(token));
      if (disallowed.length) {
        violations.push('Template "' + template.name + '" allows placements [' + template.allowedPlacements.join(', ') + ']; requested "' + intent.placement + '".');
      }
    }
  }
  const moves = intent.target && intent.target.kind !== 'keep';
  if (moves && intent.target.anchor && !template.allowAnchorMove) {
    violations.push('Template "' + template.name + '" does not allow moving float environments to another source anchor.');
  }
  if (intent.widthExpression !== null && !template.allowWidthChange) {
    violations.push('Template "' + template.name + '" does not allow changing figure width.');
  }
  if (intent.centering !== null && !template.allowCenteringChange) {
    violations.push('Template "' + template.name + '" does not allow changing centering.');
  }
  if (before && intent.layout !== 'preserve' && before.type === 'table' && !template.allowStar && intent.layout === 'double') {
    // already covered
  }
  return Array.from(new Set(violations));
}

function textWidthOf(layout: PdfColumnLayout): number {
  return Math.max(1, layout.textRight - layout.textLeft);
}

function columnWidthOf(layout: PdfColumnLayout): number {
  return Math.max(1, layout.columnWidth);
}

function envForLayout(type: 'figure' | 'table', layout: 'single' | 'double'): string {
  return type + (layout === 'double' ? '*' : '');
}

export interface WidthExpression {
  kind: 'fraction' | 'absolute' | 'unknown';
  fraction?: number;
  base?: 'linewidth' | 'columnwidth' | 'textwidth';
  points?: number;
  normalized: string;
}

export function parseWidthExpression(expression: string): WidthExpression {
  const normalized = expression.trim().replace(/^width\s*=\s*/, '').trim();
  const frac = normalized.match(/^([0-9]*\.?[0-9]+)\s*\\(linewidth|columnwidth|textwidth)$/);
  if (frac) {
    const fraction = Number(frac[1]);
    if (Number.isFinite(fraction) && fraction > 0) {
      return { kind: 'fraction', fraction, base: frac[2] as 'linewidth' | 'columnwidth' | 'textwidth', normalized };
    }
  }
  if (/^\\(linewidth|columnwidth|textwidth)$/.test(normalized)) {
    return { kind: 'fraction', fraction: 1, base: normalized.replace(/^\\/, '') as 'linewidth' | 'columnwidth' | 'textwidth', normalized };
  }
  const abs = normalized.match(/^([0-9]*\.?[0-9]+)\s*(pt|cm|mm|in)$/);
  if (abs) {
    const value = Number(abs[1]);
    const unit = abs[2];
    const factor = unit === 'pt' ? 1 : unit === 'cm' ? 28.4528 : unit === 'mm' ? 2.83465 : 72;
    if (Number.isFinite(value) && value > 0) return { kind: 'absolute', points: value * factor, normalized };
  }
  return { kind: 'unknown', normalized };
}

export function expectedWidthPoints(
  expression: string,
  layout: PdfColumnLayout,
  envName: string,
): { expected: number | null; available: number; expr: WidthExpression } {
  const expr = parseWidthExpression(expression);
  const textW = textWidthOf(layout);
  const colW = columnWidthOf(layout);
  const envLineWidth = envName.endsWith('*') ? textW : layout.columns === 2 ? colW : textW;
  const baseFor = (base: 'linewidth' | 'columnwidth' | 'textwidth' | undefined): number => {
    if (base === 'textwidth') return textW;
    if (base === 'columnwidth') return colW;
    return envLineWidth;
  };
  if (expr.kind === 'absolute' && expr.points) return { expected: expr.points, available: envLineWidth, expr };
  if (expr.kind === 'fraction' && expr.fraction) return { expected: expr.fraction * baseFor(expr.base), available: envLineWidth, expr };
  return { expected: null, available: envLineWidth, expr };
}

function makeCheck(id: string, label: string, status: ValidationCheck['status'], detail: string, before?: string | number | null, after?: string | number | null): ValidationCheck {
  return { id, label, status, detail, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) };
}

function compactNumber(n: number | undefined | null, digits = 1): string {
  return typeof n === 'number' && Number.isFinite(n) ? String(Math.round(n * 10 ** digits) / 10 ** digits) : 'n/a';
}

interface ValidateResult {
  report: LayoutValidationReport;
}

/**
 * Evaluate a candidate build against the baseline build using REAL PDF
 * geometry (from DocumentObjectMap), diagnostics, page counts and the requested
 * LayoutIntent / table edit summary. Never infers success from "exit code 0"
 * alone: target presence, geometry, column conversion, width and side effects
 * are all reported separately.
 */
export function validateLayoutCandidate(input: LayoutValidationInput): LayoutValidationReport {
  const {
    projectId,
    baseJobId,
    baseFingerprint,
    candidateFingerprint,
    baselineMap,
    candidateMap,
    baselinePageCount,
    candidatePageCount,
    baselineDiagnostics,
    candidateDiagnostics,
    candidateStatus,
    intent,
    tableEdit,
    candidatePdfText,
    baselinePdfText,
    candidateTextItems,
    baselineTextItems,
  } = input;

  const template = candidateMap.template ?? baselineMap.template;
  const beforePages = Math.max(baselinePageCount || 0, baselineMap.pageCount || 0);
  const afterPages = Math.max(candidatePageCount || 0, candidateMap.pageCount || 0);
  const compiled = (candidateStatus === 'success' || candidateStatus === 'warning') && Boolean(candidateMap && candidateMap.pageCount > 0);
  const newAll = newDiagnostics(baselineDiagnostics, candidateDiagnostics);
  const newErrors = newAll.filter((d) => d.severity === 'error');
  const newWarnings = newAll.filter((d) => d.severity === 'warning');
  const newOverfull = newAll.filter((d) => d.category === 'box' && /Overfull/i.test(d.message + ' ' + d.raw));
  const newUndefinedRefs = newAll.filter((d) => d.category === 'undefined-reference' || d.category === 'undefined-citation');
  const checks: ValidationCheck[] = [];
  const notes: string[] = [];
  const violations: string[] = [];
  const generatedAt = input.generatedAt ?? new Date().toISOString();

  // Resolve target from the baseline map (intent/tableEdit object).
  const targetId = intent?.objectId ?? tableEdit?.tableObjectId ?? '';
  const objectType = intent?.objectType ?? (tableEdit ? 'table' : undefined);
  const beforeObj = findObject(baselineMap, targetId, { type: objectType });
  const hints = beforeObj
    ? { label: beforeObj.label, type: beforeObj.type, captionText: beforeObj.captionText, captionRaw: beforeObj.captionRaw }
    : { type: objectType };
  // If the caption itself is edited, the candidate object's caption differs.
  const candidateHints = {
    ...hints,
    ...(intent?.caption !== null && intent?.caption !== undefined ? { captionRaw: intent.caption } : {}),
  };
  const afterObj = findObject(candidateMap, targetId, candidateHints);
  const afterMapped = Boolean(afterObj && afterObj.mapped);
  const before = summaryOf(beforeObj, beforePages);
  const after = summaryOf(afterObj, afterPages);

  const failureStatus: ValidationStatus = 'compile-failed';
  if (!compiled) {
    checks.push(makeCheck('no-compile-errors', '真实编译', 'fail', 'Candidate compile ' + candidateStatus + ' (' + candidateDiagnostics.filter((d) => d.severity === 'error').length + ' error(s)); no candidate PDF to validate.'));
    const summary = candidateStatus === 'cancelled'
      ? '试编译已取消，未产生候选 PDF。'
      : candidateStatus === 'timeout'
        ? '试编译超时，未产生候选 PDF。'
        : '试编译失败，未产生候选 PDF。';
    notes.push('Baseline PDF and project sources are unchanged.');
    return {
      status: failureStatus,
      summary,
      checks,
      before,
      after: null,
      baselineJobId: baseJobId,
      baseFingerprint,
      candidateFingerprint,
      pageCountBefore: beforePages,
      pageCountAfter: 0,
      newErrors: newErrors.length ? newErrors : candidateDiagnostics.filter((d) => d.severity === 'error'),
      newWarnings,
      newOverfull,
      newUndefinedRefs,
      movedObjects: [],
      templateViolations: [],
      notes,
      generatedAt,
    };
  }

  checks.push(makeCheck('no-compile-errors', '真实编译', 'pass', 'Candidate compiled (' + candidateStatus + ', ' + (candidateDiagnostics.filter((d) => d.severity === 'error').length) + ' error(s), ' + candidateDiagnostics.filter((d) => d.severity === 'warning').length + ' warning(s)).'));

  // ---- V0.4: AI text edits (prose paragraph / selection / compile fix) ----
  // These reuse the same isolated trial, source-patch validation and real
  // compile diagnostics, but validate text semantics instead of float geometry:
  // protected LaTeX content, applied target location, structural safety, and
  // regression checks (undefined refs, page count, other floats, overfull).
  if (input.textEdit) {
    const te = input.textEdit;
    const isCompileFix = te.kind === 'compile-fix';
    const protectedOptions: ProtectionCheckOptions = isCompileFix ? compileFixProtectionOptions(te.diagnostic ?? null) : {};
    const protectedCheck = checkProtectedContent(te.originalText, te.newText, protectedOptions);
    const protectedFailures = protectedCheck.violations.filter((v) => v.kind !== 'unsupported-structure');
    const protectedSuggestionOnly = !protectedCheck.ok && protectedCheck.violations.some((v) => v.kind === 'unsupported-structure');
    checks.push(
      makeCheck(
        'protected-content',
        'LaTeX 语义保护',
        protectedCheck.ok ? 'pass' : protectedFailures.length ? 'fail' : 'unknown',
        protectedCheck.ok
          ? 'Protected LaTeX content preserved (math, citations, refs, labels, paths, numbers/percentages, custom macros, environments). ' + protectedCheck.summary
          : (protectedSuggestionOnly ? 'Structure is too complex to auto-protect; suggestion-only. ' : 'Protected content would change: ') + protectedCheck.summary,
      ),
    );

    let targetStatus: 'pass' | 'fail' | 'unknown' = 'unknown';
    let targetDetail = 'Candidate source snapshot was not available to verify the applied text location.';
    const candSource = input.candidateSources?.[te.file];
    const baseSource = input.baselineSources?.[te.file];
    if (candSource !== undefined) {
      if (baseSource !== undefined && baseSource.slice(te.start, te.end) !== te.originalText) {
        targetStatus = 'fail';
        targetDetail = 'Baseline source no longer matches the original text range for ' + te.file + '; the edit is stale.';
      } else {
        const afterSlice = candSource.slice(te.start, te.end);
        if (afterSlice === te.newText) {
          targetStatus = 'pass';
          targetDetail = 'Applied text found at ' + te.file + ' [' + te.start + ', ' + te.end + ') in the candidate source snapshot (' + te.newText.length + ' chars).';
        } else if (candSource.includes(te.newText)) {
          targetStatus = 'pass';
          targetDetail = 'Applied text present in ' + te.file + ' (length changed; offsets after the edit shifted).';
        } else {
          targetStatus = 'fail';
          targetDetail = 'Candidate source does not contain the suggested text in ' + te.file + '.';
        }
      }
    }
    if (te.objectId && targetStatus !== 'fail') {
      const paragraphOk = Boolean(candidateMap.model?.paragraphs?.some((paragraph) => paragraph.id === te.objectId || paragraph.preview === te.newText.slice(0, 80)));
      const objectOk = Boolean(candidateMap.model?.objects?.some((object) => object.id === te.objectId));
      if (!paragraphOk && !objectOk) {
        targetStatus = 'fail';
        targetDetail = 'Target paragraph/object ' + te.objectId + ' was not found in the candidate paper model after the edit.';
      }
    }
    checks.push(makeCheck('text-target', '文本修改目标（源码 + 版本）', targetStatus, targetDetail));

    // Structural/template safety: AI edits must not rewrite the preamble,
    // include arbitrary files, run shell/IO commands or force page breaks.
    const newlyForbidden: string[] = [];
    const forbiddenPatterns: { re: RegExp; label: string }[] = [
      { re: /\\documentclass\b/, label: '\\documentclass' },
      { re: /\\usepackage\b/, label: '\\usepackage' },
      { re: /\\input\b/, label: '\\input' },
      { re: /\\include\b/, label: '\\include' },
      { re: /\\write(?:18)?\b/, label: '\\write' },
      { re: /\\openout\b/, label: '\\openout' },
      { re: /\\read\b/, label: '\\read' },
      { re: /\\catcode\b/, label: '\\catcode' },
      { re: /\\newcommand\b|\\renewcommand\b|\\providecommand\b|\\def\b|\\let\b/, label: 'macro definition' },
      { re: /\\(?:clearpage|newpage|pagebreak|enlargethispage)\b/, label: 'forced page break' },
      { re: /\\begin\{[^}]*\*?\}\s*\[[^\]]*H[^\]]*\]/, label: '[H] placement' },
    ];
    for (const item of forbiddenPatterns) {
      if (item.re.test(te.newText) && !item.re.test(te.originalText)) newlyForbidden.push(item.label);
    }
    checks.push(
      makeCheck(
        'template',
        '模板与结构约束',
        newlyForbidden.length ? 'fail' : 'pass',
        newlyForbidden.length
          ? 'AI edit would introduce forbidden structural/template change(s): ' + [...new Set(newlyForbidden)].join(', ') + '. Not auto-applied; edit the preamble/template manually.'
          : 'No template/preamble/include/IO/forced-break/[H] changes introduced by the text edit.',
      ),
    );

    const movedObjects = computeMovedObjects(baselineMap, candidateMap, '__ai_text_target__');
    const templateViolations = newlyForbidden.length ? ['Forbidden structural/template change in AI text edit: ' + [...new Set(newlyForbidden)].join(', ')] : [];
    pushRegressionChecks({ checks, before: null, after: null, beforePages, afterPages, newUndefinedRefs, newOverfull, newWarnings, moved: movedObjects, templateViolations, template });
    notes.push('Text edit validation reuses the isolated trial compile; it checks protected LaTeX content, target source application, structural safety and regressions. No layout geometry is claimed for prose edits.');

    const protectedFail = checks.some((c) => c.id === 'protected-content' && c.status === 'fail');
    const targetFail = targetStatus === 'fail';
    const templateFail = newlyForbidden.length > 0;
    const undefinedFail = newUndefinedRefs.length > 0;
    const targetUnknown = targetStatus === 'unknown';
    const sideEffects = checks.some((c) => ['page-count', 'other-floats', 'overfull', 'new-warnings'].includes(c.id) && c.status !== 'pass');
    let status: ValidationStatus;
    if (protectedFail || targetFail || templateFail || undefinedFail) status = 'unsatisfied';
    else if (targetUnknown) status = 'unverifiable';
    else if (sideEffects) status = 'partial';
    else status = 'satisfied';
    let summary: string;
    if (status === 'satisfied') summary = '已满足文本修改意图：受保护 LaTeX 内容、目标位置、结构约束与回归检查均通过（真实试编译）。';
    else if (status === 'partial') summary = '部分满足文本修改意图：受保护内容与目标通过，但存在页数/其他浮动体/警告等副作用（见检查项）。';
    else if (status === 'unsatisfied') summary = '无法应用该文本修改：受保护内容、目标位置、结构约束或未定义引用检查未通过（见失败项）。';
    else summary = '无法可靠验证文本修改：缺少候选源码快照或目标位置不可确认。';
    return {
      status,
      summary,
      checks,
      before: null,
      after: null,
      baselineJobId: baseJobId,
      baseFingerprint,
      candidateFingerprint,
      pageCountBefore: beforePages,
      pageCountAfter: afterPages,
      newErrors,
      newWarnings,
      newOverfull,
      newUndefinedRefs,
      movedObjects,
      templateViolations,
      notes,
      generatedAt,
    };
  }

  // Target presence / mapping reliability.
  if (!afterMapped) {
    const inModel = afterObj ? true : targetInModel(candidateMap, targetId, { label: hints.label, type: hints.type });
    if (inModel) {
      checks.push(makeCheck('target-compiled', '目标对象编译与映射', 'unknown', 'Target object exists in the candidate source but could not be reliably located in the candidate PDF (low-confidence mapping).'));
      notes.push('Manual selection or a recompile/remap is required to verify geometry.');
      const moving = intent?.target?.kind && intent.target.kind !== 'keep';
      if (moving) {
        // Cannot verify placement/move intent reliably.
        checks.push(makeCheck('placement', '目标位置意图', 'unknown', 'Candidate target geometry is unavailable (unverified mapping).'));
      }
    } else {
      checks.push(makeCheck('target-compiled', '目标对象编译与映射', 'fail', 'Target object was not found in the candidate source or its PDF.'));
    }
    // Regressions still reported.
    pushRegressionChecks({ checks, before, after, beforePages, afterPages, newUndefinedRefs, newOverfull, newWarnings, moved: [], templateViolations: violations, template });
    const regressions = checks.filter((c) => !['no-compile-errors', 'target-compiled', 'placement'].includes(c.id) && c.status !== 'pass');
    const status: ValidationStatus = !afterMapped && !targetInModel(candidateMap, targetId, { label: hints.label, type: hints.type }) ? 'unsatisfied' : 'unverifiable';
    return {
      status,
      summary: status === 'unsatisfied' ? '候选源码中找不到目标对象，无法满足意图。' : '候选 PDF 中无法可靠定位目标对象；不能确认排版意图是否满足。',
      checks,
      before,
      after: null,
      baselineJobId: baseJobId,
      baseFingerprint,
      candidateFingerprint,
      pageCountBefore: beforePages,
      pageCountAfter: afterPages,
      newErrors,
      newWarnings,
      newOverfull,
      newUndefinedRefs,
      movedObjects: [],
      templateViolations: violations,
      notes,
      generatedAt,
    };
  }

  checks.push(
    makeCheck(
      'target-compiled',
      '目标对象编译与映射',
      'pass',
      'Target located in candidate PDF at page ' + afterObj!.page + ' via ' + afterObj!.method + ' (confidence ' + afterObj!.confidence + ').',
      before ? 'page ' + before.page : null,
      'page ' + afterObj!.page,
    ),
  );

  // Template constraints.
  const templateViolations = intent ? checkTemplate(intent, template, beforeObj) : [];
  if (tableEdit && !template.allowTableEdit) templateViolations.push('Template "' + template.name + '" does not allow table edits.');
  violations.push(...templateViolations);
  checks.push(
    makeCheck(
      'template',
      '模板约束',
      templateViolations.length ? 'fail' : 'pass',
      templateViolations.length ? templateViolations.join(' ') : 'Allowed by template "' + template.name + '" (' + template.source + '); no [H]/forced breaks/template rewrites generated.',
    ),
  );

  if (intent) {
    validateLayoutIntentChecks({ checks, notes, intent, beforeObj, afterObj: afterObj!, baselineMap, candidateMap, before, after, beforePages, afterPages });
  } else if (tableEdit) {
    validateTableEditChecks({ checks, notes, tableEdit, beforeObj, afterObj: afterObj!, candidatePdfText, baselinePdfText, candidateTextItems, baselineTextItems });
  } else {
    checks.push(makeCheck('intent', '排版意图', 'unknown', 'No layout intent or table edit was supplied; only regressions were checked.'));
  }

  const movedObjects = computeMovedObjects(baselineMap, candidateMap, afterObj!.objectId);
  pushRegressionChecks({ checks, before, after, beforePages, afterPages, newUndefinedRefs, newOverfull, newWarnings, moved: movedObjects, templateViolations, template });

  // ---- classification ----
  const primaryIds = ['target-compiled', 'target-page', 'placement', 'column-layout', 'width', 'caption', 'centering', 'table-region', 'cell-values', 'highlight-styles'];
  const primary = checks.filter((c) => primaryIds.includes(c.id));
  const regressions = checks.filter((c) => ['no-compile-errors', 'undefined-refs', 'page-count', 'other-floats', 'overfull', 'template'].includes(c.id));
  const primaryFail = primary.some((c) => c.status === 'fail');
  const templateFail = checks.some((c) => c.id === 'template' && c.status === 'fail');
  const primaryUnknown = primary.some((c) => c.status === 'unknown');
  const primaryPass = primary.some((c) => c.status === 'pass');
  const anyWarn = [...primary, ...regressions].some((c) => c.status === 'warn');
  const sideEffects = checks.some((c) => ['undefined-refs', 'page-count', 'other-floats', 'overfull'].includes(c.id) && c.status !== 'pass');
  const lowConfidence = afterObj!.confidence === 'low' || afterObj!.ambiguous;

  let status: ValidationStatus;
  if (templateFail || primaryFail) status = 'unsatisfied';
  else if (lowConfidence && !primaryPass) status = 'unverifiable';
  else if (primaryUnknown && !primaryPass) status = 'unverifiable';
  else if (primaryUnknown) status = 'partial';
  else if (anyWarn || sideEffects) status = 'partial';
  else status = 'satisfied';

  // A target that mapped only through a low-confidence heuristic cannot be claimed satisfied.
  if (status === 'satisfied' && lowConfidence) status = 'unverifiable';

  let summary: string;
  if (status === 'satisfied') summary = '已满足排版意图：真实 PDF 几何、目标对象与回归检查均通过。';
  else if (status === 'partial') summary = '部分满足排版意图：目标已达成，但存在需注意的排版副作用或警告（见检查项）。';
  else if (status === 'unsatisfied') summary = '无法满足排版意图：目标检查或模板约束未通过（见失败项）；建议取消或调整意图。';
  else summary = '无法可靠验证：目标对象映射置信度不足或缺少可测量几何；请重新编译/重新映射或手动确认。';
  if (lowConfidence) notes.push('Target mapping confidence is low/ambiguous; geometry-based checks must not be treated as definitive.');

  return {
    status,
    summary,
    checks,
    before,
    after,
    baselineJobId: baseJobId,
    baseFingerprint,
    candidateFingerprint,
    pageCountBefore: beforePages,
    pageCountAfter: afterPages,
    newErrors,
    newWarnings,
    newOverfull,
    newUndefinedRefs,
    movedObjects,
    templateViolations,
    notes,
    generatedAt,
  };
}

function validateLayoutIntentChecks(args: {
  checks: ValidationCheck[];
  notes: string[];
  intent: LayoutIntent;
  beforeObj: MappedFloatGeometry | null;
  afterObj: MappedFloatGeometry;
  baselineMap: DocumentObjectMap;
  candidateMap: DocumentObjectMap;
  before: ObjectGeometrySummary | null;
  after: ObjectGeometrySummary | null;
  beforePages: number;
  afterPages: number;
}): void {
  const { checks, notes, intent, beforeObj, afterObj, baselineMap, candidateMap, beforePages, afterPages } = args;
  const layout = candidateMap.layout;
  const template = candidateMap.template;
  const textW = textWidthOf(layout);
  const colW = columnWidthOf(layout);
  const textH = Math.max(1, layout.textBottom - layout.textTop);

  // Desired column layout.
  const desiredLayout: 'single' | 'double' = intent.layout === 'preserve' ? (beforeObj?.sourceColumns ?? afterObj.sourceColumns) : intent.layout;
  const expectedEnv = envForLayout(afterObj.type, desiredLayout);
  const envMatches = afterObj.envName === expectedEnv;
  let columnStatus: ValidationCheck['status'] = 'pass';
  let columnDetail = '';
  if (!envMatches) {
    columnStatus = 'fail';
    columnDetail = 'Candidate env is ' + afterObj.envName + ', expected ' + expectedEnv + '.';
  } else if (layout.columns === 1) {
    columnStatus = 'pass';
    columnDetail = 'One-column document: ' + afterObj.envName + ' compiled as full-width (' + compactNumber(afterObj.measured.widthRatio ? afterObj.measured.widthRatio * 100 : afterObj.rect.width) + '% of page box); starred and unstarred floats are visually identical in a one-column layout.';
  } else if (desiredLayout === 'double') {
    columnStatus = afterObj.column === 'double' ? 'pass' : afterObj.column === 'unknown' ? 'unknown' : 'warn';
    columnDetail = 'Expected full-width double-column float; measured column=' + afterObj.column + ', width=' + compactNumber(afterObj.rect.width) + 'pt (' + compactNumber((afterObj.measured.widthRatio ?? 0) * 100) + '% of text width).';
  } else {
    columnStatus = afterObj.column === 'single' ? 'pass' : afterObj.column === 'unknown' ? 'unknown' : 'warn';
    columnDetail = 'Expected single-column float; measured column=' + afterObj.column + ', width=' + compactNumber(afterObj.rect.width) + 'pt (column width ' + compactNumber(colW) + 'pt).';
  }
  checks.push(makeCheck('column-layout', '单栏 / 双栏布局', columnStatus, columnDetail, beforeObj ? beforeObj.envName + ' (' + beforeObj.column + ')' : null, afterObj.envName + ' (' + afterObj.column + ')'));

  // Placement / target position.
  const anchorRef = intent.target.anchor;
  if (intent.target.kind === 'page-top' || intent.target.kind === 'page-bottom') {
    const targetPage = intent.target.page ?? beforeObj?.page ?? afterObj.page;
    const onTargetPage = afterObj.page === targetPage;
    const nearEdge =
      intent.target.kind === 'page-top'
        ? afterObj.rect.y <= layout.textTop + 0.24 * textH
        : afterObj.rect.y + afterObj.rect.height >= layout.textBottom - 0.24 * textH;
    let status: ValidationCheck['status'];
    let detail: string;
    if (onTargetPage && nearEdge) {
      status = 'pass';
      detail = 'Target ' + (intent.target.kind === 'page-top' ? 'near top' : 'near bottom') + ' of page ' + targetPage + ' (top y=' + compactNumber(afterObj.rect.y) + 'pt, text area ' + compactNumber(layout.textTop) + '–' + compactNumber(layout.textBottom) + 'pt).';
    } else if (onTargetPage) {
      status = 'warn';
      detail = 'Target stayed on page ' + targetPage + ' but not within the ' + (intent.target.kind === 'page-top' ? 'top' : 'bottom') + ' zone (top y=' + compactNumber(afterObj.rect.y) + 'pt; page text area ' + compactNumber(layout.textTop) + '–' + compactNumber(layout.textBottom) + 'pt). LaTeX float rules may override the preference.';
    } else if (Math.abs(afterObj.page - targetPage) === 1) {
      status = 'warn';
      detail = 'Target moved to adjacent page ' + afterObj.page + ' instead of page ' + targetPage + ' (LaTeX float placement may defer).';
    } else {
      status = 'fail';
      detail = 'Target is on page ' + afterObj.page + ', far from requested page ' + targetPage + '.';
    }
    checks.push(makeCheck('target-page', intent.target.kind === 'page-top' ? '页顶位置' : '页底位置', status, detail, beforeObj ? 'page ' + beforeObj.page + ', top ' + compactNumber(beforeObj.rect.y) + 'pt' : null, 'page ' + afterObj.page + ', top ' + compactNumber(afterObj.rect.y) + 'pt'));
  } else if (intent.target.kind === 'paragraph' || intent.target.kind === 'section' || anchorRef) {
    const anchor = anchorRef;
    if (!anchor) {
      checks.push(makeCheck('target-page', '锚点位置', 'unknown', 'No source anchor was supplied for the move; source placement cannot be verified against the PDF.'));
    } else {
      const baseAnchor = baselineMap.anchors.find((a) => a.id === anchor.id) ?? baselineMap.anchors.find((a) => a.file === anchor.file && Math.abs(a.line - anchor.line) <= 2) ?? baselineMap.anchors.filter((a) => a.file === anchor.file).sort((a, b) => Math.abs(a.line - anchor.line) - Math.abs(b.line - anchor.line))[0];
      let candAnchor = candidateMap.anchors.find((a) => a.id === anchor.id);
      if (!candAnchor && baseAnchor) {
        candAnchor = candidateMap.anchors.find((a) => a.file === baseAnchor.file && a.kind === baseAnchor.kind && a.sectionId && a.sectionId === baseAnchor.sectionId && a.title === baseAnchor.title);
      }
      if (!candAnchor && baseAnchor) {
        const sameKind = candidateMap.anchors.filter((a) => a.file === baseAnchor.file && a.kind === baseAnchor.kind);
        candAnchor = sameKind.sort((a, b) => Math.abs(a.line - baseAnchor.line) - Math.abs(b.line - baseAnchor.line))[0];
      }
      const targetPage = baseAnchor?.page ?? intent.target.page ?? beforeObj?.page;
      if (!candAnchor || !baseAnchor) {
        checks.push(makeCheck('target-page', anchor.kind === 'section' ? '章节锚点附近' : '段落锚点附近', 'unknown', 'Could not locate the anchor in the baseline/candidate PDF mapping; page proximity is unverified.'));
      } else {
        const pageDelta = Math.abs(afterObj.page - targetPage);
        const dy = Math.abs(afterObj.rect.y + afterObj.rect.height / 2 - candAnchor.y);
        const near = dy <= 0.38 * layout.pageHeight;
        let status: ValidationCheck['status'];
        let detail: string;
        if (pageDelta === 0 && near) {
          status = 'pass';
          detail = 'Target sits on the anchor page (' + targetPage + ') near the anchor (Δy=' + compactNumber(dy) + 'pt; page height ' + compactNumber(layout.pageHeight) + 'pt).';
        } else if (pageDelta === 0) {
          status = 'warn';
          detail = 'Target is on the anchor page (' + targetPage + ') but ' + compactNumber(dy) + 'pt vertically from the anchor; LaTeX float rules may place it elsewhere on the page.';
        } else if (pageDelta === 1) {
          status = 'warn';
          detail = 'Target landed on adjacent page ' + afterObj.page + ' (anchor page ' + targetPage + '); LaTeX float rules may defer floats.';
        } else {
          status = 'fail';
          detail = 'Target is on page ' + afterObj.page + ', ' + pageDelta + ' pages away from anchor page ' + targetPage + '.';
        }
        checks.push(makeCheck('target-page', anchor.kind === 'section' ? '章节锚点附近' : '段落锚点附近', status, detail, 'anchor page ' + targetPage, 'target page ' + afterObj.page + ', Δy ' + compactNumber(dy) + 'pt'));
      }
    }
  } else {
    // keep: no move requested; report page drift if any.
    const beforePage = beforeObj?.page ?? afterObj.page;
    const delta = afterObj.page - beforePage;
    checks.push(
      makeCheck(
        'target-page',
        '页面位置（仅属性修改）',
        delta === 0 ? 'pass' : Math.abs(delta) === 1 ? 'warn' : 'fail',
        delta === 0 ? 'Target stayed on page ' + afterObj.page + '.' : 'Target moved from page ' + beforePage + ' to ' + afterObj.page + ' due to LaTeX float placement.',
        'page ' + beforePage,
        'page ' + afterObj.page,
      ),
    );
  }

  // Placement argument check.
  if (intent.placement !== null) {
    const desired = intent.placement.trim();
    const normalizedAfter = (afterObj.placement || '').trim();
    const tokensMatch = (() => {
      if (desired === '') return normalizedAfter === '';
      const a = desired.replace(/^\[|\]$/g, '').split('').sort().join('');
      const b = normalizedAfter.replace(/^\[|\]$/g, '').split('').sort().join('');
      return a === b;
    })();
    checks.push(
      makeCheck(
        'placement',
        '浮动位置参数',
        tokensMatch ? 'pass' : 'warn',
        tokensMatch ? 'Source placement is [' + desired + '].' : 'Source placement is [' + normalizedAfter + '] (wanted [' + desired + ']); check the patch/source.',
        beforeObj ? '[' + (beforeObj.placement || '') + ']' : null,
        '[' + normalizedAfter + ']',
      ),
    );
  }

  // Width check for figures.
  if (intent.widthExpression !== null) {
    const expr = intent.widthExpression.trim();
    const { expected, available, expr: parsed } = expectedWidthPoints(expr, layout, afterObj.envName);
    const measured = afterObj.bodyRect?.width ?? afterObj.measured.bodyWidth ?? null;
    const bodyW = measured ?? afterObj.rect.width;
    const tolerance = Math.max(3, 0.07 * (expected ?? bodyW));
    if (expected !== null && measured !== null) {
      const ok = Math.abs(measured - expected) <= tolerance;
      const fits = measured <= available * 1.035;
      checks.push(
        makeCheck(
          'width',
          '图片宽度',
          ok ? (fits ? 'pass' : 'fail') : 'fail',
          (ok ? 'Rendered image width matches requested ' + expr + '.' : 'Rendered image width ' + compactNumber(measured) + 'pt differs from expected ' + compactNumber(expected) + 'pt for ' + expr + '.') + ' Available line width ' + compactNumber(available) + 'pt' + (fits ? '' : ' — image exceeds the available width (over-width).'),
          beforeObj ? compactNumber(beforeObj.bodyRect?.width ?? beforeObj.measured.bodyWidth) + 'pt' : null,
          compactNumber(measured) + 'pt (expected ' + compactNumber(expected) + 'pt)',
        ),
      );
      if (!fits) notes.push('Measured image body width ' + compactNumber(measured) + 'pt exceeds available width ' + compactNumber(available) + 'pt.');
    } else if (expected !== null && measured === null) {
      checks.push(makeCheck('width', '图片宽度', 'unknown', 'Image body width could not be measured in the candidate PDF; expected ' + compactNumber(expected) + 'pt for ' + expr + '.'));
    } else {
      // Unparseable expression: compare relative change if possible.
      const beforeW = beforeObj?.bodyRect?.width ?? beforeObj?.measured.bodyWidth;
      if (beforeW && measured) {
        checks.push(makeCheck('width', '图片宽度', 'unknown', 'Width expression "' + expr + '" is not a relative/explicit length EasyTex can predict; measured body width changed ' + compactNumber(beforeW) + 'pt → ' + compactNumber(measured) + 'pt. Verify visually.', compactNumber(beforeW) + 'pt', compactNumber(measured) + 'pt'));
      } else {
        checks.push(makeCheck('width', '图片宽度', 'unknown', 'Width expression "' + expr + '" could not be verified from real PDF geometry.'));
      }
    }
    if (parsed.kind !== 'unknown' && intent.widthExpression) notes.push('Width measured from real PDF image/form bbox (' + compactNumber(bodyW) + 'pt); expected ' + compactNumber(expected) + 'pt from ' + expr + '.');
  }

  // Caption check.
  if (intent.caption !== null) {
    const wanted = normalizeSpace(intent.caption);
    const afterCaption = normalizeSpace(afterObj.captionText ?? afterObj.captionRaw ?? '');
    const rawMatch = (afterObj.captionRaw ?? '').includes(intent.caption.trim());
    const textMatch = wanted.length > 0 && (afterCaption.includes(wanted) || afterCaption.replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '').includes(wanted.replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '')));
    checks.push(
      makeCheck(
        'caption',
        '题注',
        rawMatch || textMatch ? 'pass' : afterCaption ? 'warn' : 'unknown',
        rawMatch || textMatch ? 'Candidate source/PDF reflects the edited caption.' : 'Could not confirm the edited caption in the candidate mapping/PDF text.',
      ),
    );
  }

  // Centering check.
  if (intent.centering !== null) {
    const applyCentering = intent.centering;
    const actual = afterObj.centering;
    if (typeof actual === 'boolean') {
      checks.push(makeCheck('centering', '居中方式', actual === applyCentering ? 'pass' : 'fail', actual === applyCentering ? 'Source centering matches requested ' + (applyCentering ? 'centered' : 'left-aligned') + ' layout.' : 'Source centering is ' + (actual ? 'centered' : 'left-aligned') + ', expected ' + (applyCentering ? 'centered' : 'left-aligned') + '.'));
    } else {
      checks.push(makeCheck('centering', '居中方式', 'unknown', 'Centering could not be read from the candidate source mapping.'));
    }
  }
  void textW;
  void template;
  void beforePages;
  void afterPages;
}

function runsInTableRegion(
  items: PdfTextRun[] | undefined,
  obj: MappedFloatGeometry,
): { items: PdfTextRun[]; scoped: boolean; note: string } {
  if (!items || items.length === 0) return { items: [], scoped: false, note: 'no candidate text runs were supplied' };
  const hasCoords = items.some((item) => typeof item.x === 'number' && typeof item.y === 'number' && typeof item.width === 'number' && typeof item.height === 'number');
  if (!hasCoords) return { items: [], scoped: false, note: 'candidate text runs have no coordinates' };
  if (!obj.mapped || obj.page < 1) return { items: [], scoped: false, note: 'target table is not mapped to a PDF page' };
  const pad = 12;
  const inside = (item: PdfTextRun, rect: { x: number; y: number; width: number; height: number }): boolean => {
    if (item.page !== obj.page) return false;
    if (typeof item.x !== 'number' || typeof item.y !== 'number' || typeof item.width !== 'number' || typeof item.height !== 'number') return false;
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    return cx >= rect.x - pad && cx <= rect.x + rect.width + pad && cy >= rect.y - pad && cy <= rect.y + rect.height + pad;
  };
  const full = items.filter((item) => inside(item, obj.rect));
  if (full.length > 0) return { items: full, scoped: true, note: 'full float rect' };
  const bodyRect = obj.bodyRect;
  if (bodyRect && bodyRect.width > 0 && bodyRect.height > 0) {
    const body = items.filter((item) => inside(item, bodyRect));
    if (body.length > 0) return { items: body, scoped: true, note: 'table body rect' };
  }
  return { items: [], scoped: false, note: 'no text runs fell inside the mapped table rect' };
}

function validateTableEditChecks(args: {
  checks: ValidationCheck[];
  notes: string[];
  tableEdit: TableEditSummary;
  beforeObj: MappedFloatGeometry | null;
  afterObj: MappedFloatGeometry;
  candidatePdfText?: string;
  baselinePdfText?: string;
  candidateTextItems?: PdfTextRun[];
  baselineTextItems?: PdfTextRun[];
}): void {
  const { checks, notes, tableEdit, beforeObj, afterObj, candidatePdfText, baselinePdfText, candidateTextItems } = args;
  const pdfText = normalizeSpace(candidatePdfText ?? '');
  const changed = tableEdit.changedCells ?? [];
  const highlightChanges = tableEdit.highlightChanges ?? [];
  const region = runsInTableRegion(candidateTextItems, afterObj);
  const regionScoped = region.scoped && region.items.length > 0;
  const regionText = regionScoped ? normalizeSpace(region.items.map((item) => item.str).join(' ')) : '';
  const targetText = regionScoped ? regionText : pdfText;
  const rectLabel = 'p' + afterObj.page + ' [' + [afterObj.rect.x, afterObj.rect.y, afterObj.rect.width, afterObj.rect.height].map((n) => Math.round(n * 10) / 10).join(', ') + ']';
  const regionDesc = regionScoped ? 'target table region (page ' + rectLabel + ', ' + region.note + ')' : 'whole-document fallback (' + region.note + ')';
  checks.push(
    makeCheck(
      'table-region',
      '目标表格区域文本验证',
      regionScoped ? 'pass' : 'warn',
      regionScoped
        ? 'Scoped ' + region.items.length + ' candidate PDF text run(s) to the ' + regionDesc + '; ' + regionText.length + ' chars used for table-value checks.'
        : 'Could not scope candidate PDF text to the target table region (' + region.note + '); table values were checked against the whole PDF text instead.',
      beforeObj ? 'page ' + beforeObj.page + ' rect ' + [beforeObj.rect.x, beforeObj.rect.y, beforeObj.rect.width, beforeObj.rect.height].map((n) => Math.round(n * 10) / 10).join(', ') : null,
      'page ' + rectLabel,
    ),
  );
  const expectedValues = new Set<string>();
  for (const cell of changed) {
    const raw = normalizeSpace(cell.rendered || cell.after || '');
    const plain = normalizeSpace(raw.replace(/\\textbf\{([^{}]*)\}/g, '$1').replace(/\\underline\{([^{}]*)\}/g, '$1').replace(/\\%/g, '%').replace(/\\&/g, '&').replace(/\\_/g, '_'));
    if (plain) expectedValues.add(plain);
  }
  if (expectedValues.size === 0) {
    checks.push(makeCheck('cell-values', '单元格数值进入真实 PDF', 'pass', 'No numeric/text cell values changed; only highlight wrappers were updated.'));
  } else if (!targetText) {
    checks.push(makeCheck('cell-values', '单元格数值进入真实 PDF', 'unknown', 'Candidate PDF text was not available for value verification.'));
  } else {
    const missing = [...expectedValues].filter((value) => !targetText.includes(value));
    const outsideOnly = regionScoped ? missing.filter((value) => pdfText.includes(value)) : [];
    checks.push(
      makeCheck(
        'cell-values',
        '单元格数值进入真实 PDF',
        missing.length ? 'fail' : 'pass',
        missing.length
          ? 'Edited value(s) not found in ' + regionDesc + ': ' + missing.join(', ') + (outsideOnly.length ? ' (found only outside the target table region: ' + outsideOnly.join(', ') + ')' : '') + '.'
          : 'Edited value(s) ' + [...expectedValues].join(', ') + ' found in the ' + regionDesc + ' of the real candidate PDF.',
        baselinePdfText ? 'baseline PDF checked' : null,
        [...expectedValues].join(', '),
      ),
    );
  }
  const renderedForCells = [...changed.map((c) => c.rendered), ...highlightChanges.map((c) => c.rendered)];
  // Highlight wrappers are generated by EasyTex itself in the minimal patches;
  // verify source wrappers, then attempt a best-effort PDF font check inside the
  // target table region. Subset font names are often generic, so an inconclusive
  // font check is not a failure when wrappers exist and values are present.
  const requiredBest = [...changed.filter((c) => c.highlight === 'best'), ...highlightChanges.filter((c) => c.after === 'best')];
  const requiredSecond = [...changed.filter((c) => c.highlight === 'second'), ...highlightChanges.filter((c) => c.after === 'second')];
  const missingBold = requiredBest.filter((c) => !c.rendered.includes('\\textbf{'));
  const missingUnderline = requiredSecond.filter((c) => !c.rendered.includes('\\underline{'));
  const boldTargets = requiredBest
    .map((c) => {
      const start = c.rendered.indexOf('\\textbf{');
      if (start < 0) return '';
      const end = c.rendered.indexOf('}', start + 8);
      return end > start ? c.rendered.slice(start + 8, end).replace(/\\%/g, '%').trim() : '';
    })
    .filter(Boolean);
  const fontItems = regionScoped ? region.items : candidateTextItems ?? [];
  let fontVerified = false;
  let fontDetail = '';
  if (boldTargets.length && fontItems.length > 0) {
    const targetValue = boldTargets[0];
    const items = fontItems.filter((item) => item.str.includes(targetValue));
    const regularItems = fontItems.filter((item) => /^[0-9]+(?:\.[0-9]+)?$/.test(item.str.trim()) && !item.str.includes(targetValue));
    if (items.length && regularItems.length) {
      const targetFonts = new Set(items.map((i) => i.fontName));
      const regularFonts = new Set(regularItems.map((i) => i.fontName));
      const bolded = [...targetFonts].some((font) => /bold|bx|cmbx|semibold/i.test(font) || !regularFonts.has(font));
      if (bolded) {
        fontVerified = true;
        fontDetail = ' PDF font differs from regular numeric cells in the target table region (' + [...targetFonts].join(', ') + ').';
      }
    }
  }
  if (missingBold.length || missingUnderline.length) {
    checks.push(makeCheck('highlight-styles', '最优 / 次优高亮样式', 'fail', 'Source patches are missing managed highlight wrappers: ' + (missingBold.length ? missingBold.length + ' best cell(s) without bold wrapper; ' : '') + (missingUnderline.length ? missingUnderline.length + ' second-best cell(s) without underline wrapper.' : '')));
  } else {
    const wrapperCount = requiredBest.length + requiredSecond.length;
    const allRenderedPresent = renderedForCells.every((raw) => {
      const plain = normalizeSpace(raw.replace(/\\textbf\{([^{}]*)\}/g, '$1').replace(/\\underline\{([^{}]*)\}/g, '$1').replace(/\\%/g, '%'));
      return !plain || !targetText || targetText.includes(plain);
    });
    checks.push(
      makeCheck(
        'highlight-styles',
        '最优 / 次优高亮样式',
        allRenderedPresent ? 'pass' : 'warn',
        wrapperCount === 0
          ? 'No highlight wrappers changed; no style verification needed.'
          : allRenderedPresent
            ? 'Source wrappers verified (' + requiredBest.length + ' bold, ' + requiredSecond.length + ' underline) and highlighted values are present in the ' + regionDesc + '.' + (fontVerified ? fontDetail : ' PDF subset font names were inconclusive; underline rules are vector graphics, so style is verified through minimal LaTeX wrappers + real compilation + PDF text presence.')
            : 'Some highlighted values were not found in the ' + regionDesc + '.',
      ),
    );
  }
  notes.push('Table value/highlight checks are scoped to the candidate target table region when candidate PDF text coordinates are available; otherwise they fall back to whole-document text and report a warning. PDF subset fonts may expose generic names and underlines are vector rules.');
  void beforeObj;
}
function computeMovedObjects(
  baselineMap: DocumentObjectMap,
  candidateMap: DocumentObjectMap,
  targetId: string,
): { objectId: string; label?: string; type: 'figure' | 'table'; beforePage: number; afterPage: number; beforeY?: number; afterY?: number }[] {
  const moved: { objectId: string; label?: string; type: 'figure' | 'table'; beforePage: number; afterPage: number; beforeY?: number; afterY?: number }[] = [];
  for (const b of baselineMap.objects) {
    if (!b.mapped || b.objectId === targetId) continue;
    const a = candidateMap.objects.find((item) => item.objectId === b.objectId) ?? candidateMap.objects.find((item) => b.label && item.label === b.label);
    if (!a || !a.mapped) continue;
    const dy = Math.abs(a.rect.y - b.rect.y);
    if (a.page !== b.page || dy > 12) {
      moved.push({
        objectId: b.objectId,
        ...(b.label ? { label: b.label } : {}),
        type: b.type,
        beforePage: b.page,
        afterPage: a.page,
        beforeY: Math.round(b.rect.y * 10) / 10,
        afterY: Math.round(a.rect.y * 10) / 10,
      });
    }
  }
  return moved;
}

function pushRegressionChecks(args: {
  checks: ValidationCheck[];
  before: ObjectGeometrySummary | null;
  after: ObjectGeometrySummary | null;
  beforePages: number;
  afterPages: number;
  newUndefinedRefs: LatexDiagnostic[];
  newOverfull: LatexDiagnostic[];
  newWarnings: LatexDiagnostic[];
  moved: { objectId: string; label?: string; type: 'figure' | 'table'; beforePage: number; afterPage: number }[];
  templateViolations: string[];
  template: TemplateProfile;
}): void {
  const { checks, after, afterPages, beforePages, newUndefinedRefs, newOverfull, newWarnings, moved } = args;
  checks.push(
    makeCheck(
      'undefined-refs',
      '未定义引用 / 文献',
      newUndefinedRefs.length === 0 ? 'pass' : 'fail',
      newUndefinedRefs.length === 0 ? 'No new undefined references or citations.' : 'New undefined references/citations: ' + newUndefinedRefs.slice(0, 3).map((d) => d.message).join('; '),
      '0 new',
      newUndefinedRefs.length + ' new',
    ),
  );
  const pageDelta = afterPages - beforePages;
  checks.push(
    makeCheck(
      'page-count',
      '页面总数',
      pageDelta <= 0 ? 'pass' : pageDelta === 1 ? 'warn' : 'warn',
      pageDelta === 0 ? 'Page count unchanged (' + afterPages + ').' : 'Page count changed ' + beforePages + ' → ' + afterPages + ' (' + (pageDelta > 0 ? '+' : '') + pageDelta + ').',
      beforePages,
      afterPages,
    ),
  );
  checks.push(
    makeCheck(
      'other-floats',
      '其他对象位置',
      moved.length === 0 ? 'pass' : 'warn',
      moved.length === 0 ? 'No other mapped figures/tables moved to another page or >12pt vertically.' : 'Other objects moved: ' + moved.slice(0, 4).map((m) => (m.label || m.objectId) + ' p' + m.beforePage + '→p' + m.afterPage).join(', ') + (moved.length > 4 ? '…' : ''),
    ),
  );
  checks.push(
    makeCheck(
      'overfull',
      'Overfull / 超栏警告',
      newOverfull.length === 0 ? 'pass' : 'warn',
      newOverfull.length === 0 ? 'No new Overfull box warnings.' : 'New Overfull box warning(s): ' + newOverfull.slice(0, 2).map((d) => d.message).join('; '),
      '0 new',
      newOverfull.length + ' new',
    ),
  );
  if (newWarnings.length > 0 && newOverfull.length === 0 && newUndefinedRefs.length === 0) {
    checks.push(makeCheck('new-warnings', '新增警告', 'warn', 'New warning(s): ' + newWarnings.slice(0, 3).map((d) => d.message).join('; ')));
  }
  if (after && after.column === 'double' && after.bodyWidth !== undefined && after.widthRatio !== undefined && after.widthRatio < 0.45) {
    checks.push(makeCheck('column-span', '双栏对象跨栏宽度', 'warn', 'Double-column object body width is only ' + compactNumber(after.widthRatio * 100) + '% of the text width; caption may span both columns while the image does not.'));
  }
}

export function validateLayoutCandidateSafe(input: LayoutValidationInput): LayoutValidationReport {
  try {
    return validateLayoutCandidate(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: 'unverifiable',
      summary: '验证过程出现内部错误，无法确认排版结果：' + message,
      checks: [makeCheck('validation-internal', '验证过程', 'unknown', message)],
      before: null,
      after: null,
      baselineJobId: input.baseJobId,
      baseFingerprint: input.baseFingerprint,
      candidateFingerprint: input.candidateFingerprint,
      pageCountBefore: input.baselinePageCount,
      pageCountAfter: input.candidatePageCount,
      newErrors: [], newWarnings: [], newOverfull: [], newUndefinedRefs: [],
      movedObjects: [],
      templateViolations: [],
      notes: [message],
      generatedAt: new Date().toISOString(),
    };
  }
}

void EPS;
