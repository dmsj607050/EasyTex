import { useCallback, useMemo, useRef, useState } from 'react';
import type { PaperTable } from '@/types';

/** Maximum number of undo steps kept in memory. */
export const MAX_HISTORY = 50;

/** The editable slice of a PaperTable that participates in undo/redo. */
export type TableDraft = Pick<
  PaperTable,
  | 'caption'
  | 'label'
  | 'columns'
  | 'rows'
  | 'placement'
  | 'style'
  | 'autoHighlight'
  | 'markSecondBest'
>;

export function tableDraftOf(table: PaperTable): TableDraft {
  return {
    caption: table.caption,
    label: table.label,
    columns: table.columns,
    rows: table.rows,
    placement: table.placement,
    style: table.style,
    autoHighlight: table.autoHighlight,
    markSecondBest: table.markSecondBest,
  };
}

export interface TableHistory {
  canUndo: boolean;
  canRedo: boolean;
  /**
   * Record the pre-change draft before applying a change.
   * Consecutive edits that share a non-null coalesceKey (typing in the same field)
   * collapse into one undo step until the coalescing run is ended.
   */
  record: (previous: TableDraft, coalesceKey?: string | null) => void;
  /** End the current typing run (call on blur and after discrete actions). */
  endCoalesce: () => void;
  /** Pop the previous draft and stash the current one for redo. */
  undo: (current: TableDraft) => TableDraft | null;
  /** Pop the next draft and push the current one back onto the undo stack. */
  redo: (current: TableDraft) => TableDraft | null;
}

/**
 * In-memory undo/redo history for the Smart Table editor.
 *
 * The store remains the single source of truth for the current table; this hook
 * only keeps past/future TableDraft snapshots and merges typing within the same
 * field into a single step. History is capped at MAX_HISTORY entries.
 */
export function useTableHistory(): TableHistory {
  const pastRef = useRef<TableDraft[]>([]);
  const futureRef = useRef<TableDraft[]>([]);
  const coalesceRef = useRef<string | null>(null);
  const [flags, setFlags] = useState({ canUndo: false, canRedo: false });

  const sync = useCallback(() => {
    setFlags((previous) => {
      const canUndo = pastRef.current.length > 0;
      const canRedo = futureRef.current.length > 0;
      return previous.canUndo === canUndo && previous.canRedo === canRedo
        ? previous
        : { canUndo, canRedo };
    });
  }, []);

  const record = useCallback(
    (previous: TableDraft, coalesceKey: string | null = null) => {
      const coalescing =
        coalesceKey !== null && coalesceKey === coalesceRef.current && pastRef.current.length > 0;
      futureRef.current = [];
      if (coalescing) {
        coalesceRef.current = coalesceKey;
        sync();
        return;
      }
      pastRef.current.push(previous);
      if (pastRef.current.length > MAX_HISTORY) {
        pastRef.current.splice(0, pastRef.current.length - MAX_HISTORY);
      }
      coalesceRef.current = coalesceKey;
      sync();
    },
    [sync],
  );

  const endCoalesce = useCallback(() => {
    coalesceRef.current = null;
  }, []);

  const undo = useCallback(
    (current: TableDraft): TableDraft | null => {
      coalesceRef.current = null;
      const previous = pastRef.current.pop();
      if (!previous) {
        sync();
        return null;
      }
      futureRef.current.push(current);
      if (futureRef.current.length > MAX_HISTORY) {
        futureRef.current.splice(0, futureRef.current.length - MAX_HISTORY);
      }
      sync();
      return previous;
    },
    [sync],
  );

  const redo = useCallback(
    (current: TableDraft): TableDraft | null => {
      coalesceRef.current = null;
      const next = futureRef.current.pop();
      if (!next) {
        sync();
        return null;
      }
      pastRef.current.push(current);
      if (pastRef.current.length > MAX_HISTORY) {
        pastRef.current.splice(0, pastRef.current.length - MAX_HISTORY);
      }
      sync();
      return next;
    },
    [sync],
  );

  return useMemo(
    () => ({
      canUndo: flags.canUndo,
      canRedo: flags.canRedo,
      record,
      endCoalesce,
      undo,
      redo,
    }),
    [flags, record, endCoalesce, undo, redo],
  );
}
