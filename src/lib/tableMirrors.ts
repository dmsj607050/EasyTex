/**
 * Smart Table source-of-truth helpers.
 *
 * The marker block inside main.tex is the canonical table content compiled by
 * LaTeX. Files under tables/ are one-way generated mirrors: they are never
 * \\input-ed by the manuscript, so compiling does not duplicate tables.
 */
export function tableMirrorPath(key: string): string {
  const clean = key.replace(/^tab:/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  if (clean === 'main-results') return 'tables/main_results.tex';
  return 'tables/' + (clean || 'table') + '.tex';
}

export function extractTableMarkerBlocks(content: string): Array<{ key: string; code: string; start: number; end: number }> {
  const markerRe = /% >>> EasyTex table:([^\n]+)\n([\s\S]*?)% <<< EasyTex table:\1/g;
  const blocks: Array<{ key: string; code: string; start: number; end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = markerRe.exec(content)) !== null) {
    blocks.push({ key: match[1].trim(), code: match[2].trim(), start: match.index, end: match.index + match[0].length });
  }
  return blocks;
}
