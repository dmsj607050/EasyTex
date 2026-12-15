export interface SubplotCell {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SubplotLayout {
  width: number;
  height: number;
  cells: SubplotCell[];
}

export const SUBPLOT_WIDTH = 860;
export const SUBPLOT_CELL_HEIGHT = 300;

/**
 * Grid for 1–4 subplots:
 * - 1: one full-width cell
 * - 2: 1 x 2
 * - 3: 2 x 2 with the third panel spanning both columns
 * - 4: 2 x 2
 */
export function getSubplotLayout(count: number, gridTop: number, width = SUBPLOT_WIDTH): SubplotLayout {
  const safe = Math.max(1, Math.min(4, count));
  const padX = 20;
  const gap = 18;
  const bottomPad = 14;
  const cellW = (width - padX * 2 - gap) / 2;
  const rows = safe <= 2 ? 1 : 2;
  const cells: SubplotCell[] = [];

  if (safe === 1) {
    cells.push({ index: 0, x: padX, y: gridTop, w: width - padX * 2, h: SUBPLOT_CELL_HEIGHT });
  } else {
    for (let i = 0; i < safe; i += 1) {
      if (safe === 3 && i === 2) {
        cells.push({ index: i, x: padX, y: gridTop + SUBPLOT_CELL_HEIGHT + gap, w: width - padX * 2, h: SUBPLOT_CELL_HEIGHT });
      } else {
        const row = Math.floor(i / 2);
        const col = i % 2;
        cells.push({
          index: i,
          x: padX + col * (cellW + gap),
          y: gridTop + row * (SUBPLOT_CELL_HEIGHT + gap),
          w: cellW,
          h: SUBPLOT_CELL_HEIGHT,
        });
      }
    }
  }

  const height = gridTop + rows * SUBPLOT_CELL_HEIGHT + (rows - 1) * gap + bottomPad;
  return { width, height, cells };
}
