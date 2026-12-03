// Virtualized "haunted ledger" grid: renders only the visible rows and columns. Possessed
// cells glow and carry an icon plus a text label naming the detector (Requirement 3.2, 12.3).
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { addr, colToLetters } from '../core/a1.ts';
import type { SheetData } from '../worker/protocol.ts';
import type { DetectorId, Finding } from '../findings/types.ts';
import { DETECTOR_NAMES } from '../findings/types.ts';
import { setRule } from './dynamicStyles.ts';
import { parseA1 } from '../core/a1.ts';

export const ROW_H = 26;
export const COL_W = 112;
const OVERSCAN = 4;
const key = (r: number, c: number) => r * 16384 + c;

export const DETECTOR_ICONS: Record<DetectorId, string> = { 'range-ghost': '👻', 'imposter-cell': '🎭', truncation: '✂️' };

interface Props {
  readonly sheet: SheetData;
  readonly findings: readonly Finding[];
  readonly selected: Finding | null;
  readonly onSelectCell?: (row: number, col: number) => void;
}

export function Grid({ sheet, findings, selected }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0, h: 600, w: 900 });
  const [cursor, setCursor] = useState<{ row: number; col: number }>({ row: 0, col: 0 });

  const index = useMemo(() => {
    const m = new Map<number, number>();
    for (let i = 0; i < sheet.rows.length; i++) m.set(key(sheet.rows[i], sheet.cols[i]), i);
    return m;
  }, [sheet]);

  const possessed = useMemo(() => {
    const m = new Map<number, Set<DetectorId>>();
    for (const f of findings) {
      if (f.sheet !== sheet.name) continue;
      for (const a of f.cells) {
        const p = parseA1(a);
        if (!p) continue;
        const k = key(p.row, p.col);
        (m.get(k) ?? m.set(k, new Set()).get(k)!).add(f.detector);
      }
    }
    return m;
  }, [findings, sheet.name]);

  const outlined = useMemo(() => {
    const s = new Set<number>();
    if (selected && selected.sheet === sheet.name) for (const a of selected.cells) { const p = parseA1(a); if (p) s.add(key(p.row, p.col)); }
    return s;
  }, [selected, sheet.name]);

  const nRows = Math.max(sheet.lastRow + 2, 30);
  const nCols = Math.max(sheet.lastCol + 2, 8);

  const onScroll = useCallback(() => {
    const v = viewport.current;
    if (v) setScroll({ top: v.scrollTop, left: v.scrollLeft, h: v.clientHeight, w: v.clientWidth });
  }, []);
  useEffect(() => {
    onScroll();
    const v = viewport.current;
    if (!v || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(onScroll);
    ro.observe(v);
    return () => ro.disconnect();
  }, [onScroll, sheet]);

  // Scroll to and select the anchor of the selected finding.
  useEffect(() => {
    if (!selected || selected.sheet !== sheet.name) return;
    const p = parseA1(selected.anchor);
    const v = viewport.current;
    if (!p || !v) return;
    v.scrollTop = Math.max(0, p.row * ROW_H - v.clientHeight / 2);
    v.scrollLeft = Math.max(0, p.col * COL_W - v.clientWidth / 3);
    setCursor({ row: p.row, col: p.col });
    onScroll();
  }, [selected, sheet.name, onScroll]);

  const r0 = Math.max(0, Math.floor(scroll.top / ROW_H) - OVERSCAN);
  const r1 = Math.min(nRows - 1, Math.ceil((scroll.top + scroll.h) / ROW_H) + OVERSCAN);
  const c0 = Math.max(0, Math.floor(scroll.left / COL_W) - 1);
  const c1 = Math.min(nCols - 1, Math.ceil((scroll.left + scroll.w) / COL_W) + 1);

  // CSSOM rules instead of inline style attributes (CSP style-src 'self').
  setRule('.grid-spacer', { width: `${nCols * COL_W}px`, height: `${nRows * ROW_H}px` });
  setRule('.grid-window', {
    transform: `translate(${c0 * COL_W}px, ${r0 * ROW_H}px)`,
    'grid-template-columns': `repeat(${c1 - c0 + 1}, ${COL_W}px)`,
  });
  setRule('.grid-colhdr-inner', {
    transform: `translateX(${c0 * COL_W - scroll.left}px)`,
    'grid-template-columns': `repeat(${c1 - c0 + 1}, ${COL_W}px)`,
  });
  setRule('.grid-rowhdr-inner', { transform: `translateY(${r0 * ROW_H - scroll.top}px)` });

  const cellAt = (r: number, c: number) => index.get(key(r, c));
  const cur = cellAt(cursor.row, cursor.col);
  const curPossessed = possessed.get(key(cursor.row, cursor.col));

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const d: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const mv = d[e.key];
    if (!mv) return;
    e.preventDefault();
    const row = Math.min(nRows - 1, Math.max(0, cursor.row + mv[0]));
    const col = Math.min(nCols - 1, Math.max(0, cursor.col + mv[1]));
    setCursor({ row, col });
    const v = viewport.current;
    if (v) {
      if (row * ROW_H < v.scrollTop) v.scrollTop = row * ROW_H;
      if ((row + 1) * ROW_H > v.scrollTop + v.clientHeight) v.scrollTop = (row + 1) * ROW_H - v.clientHeight;
      if (col * COL_W < v.scrollLeft) v.scrollLeft = col * COL_W;
      if ((col + 1) * COL_W > v.scrollLeft + v.clientWidth) v.scrollLeft = (col + 1) * COL_W - v.clientWidth;
    }
  };

  const rows: number[] = [];
  for (let r = r0; r <= r1; r++) rows.push(r);
  const cols: number[] = [];
  for (let c = c0; c <= c1; c++) cols.push(c);

  return (
    <section className="grid-panel" aria-label={`Sheet ${sheet.name}`}>
      <div className="formula-bar" aria-live="polite">
        <span className="fb-addr">{addr(cursor.row, cursor.col)}</span>
        <span className="fb-content">
          {cur === undefined ? '' : sheet.formulas[cur] ?? sheet.display[cur]}
          {cur !== undefined && sheet.unsupported[cur] ? <em className="fb-unsupported"> (cannot evaluate: {sheet.unsupported[cur]})</em> : null}
          {curPossessed ? <strong className="fb-possessed"> — possessed by {[...curPossessed].map((d) => DETECTOR_NAMES[d]).join(', ')}</strong> : null}
        </span>
      </div>
      <div className="grid-frame">
        <div className="grid-corner" aria-hidden="true" />
        <div className="grid-colhdr" aria-hidden="true">
          <div className="grid-colhdr-inner">{cols.map((c) => <div key={c} className="hdr">{colToLetters(c)}</div>)}</div>
        </div>
        <div className="grid-rowhdr" aria-hidden="true">
          <div className="grid-rowhdr-inner">{rows.map((r) => <div key={r} className="hdr rowhdr">{r + 1}</div>)}</div>
        </div>
        <div
          className="grid-viewport" ref={viewport} onScroll={onScroll} tabIndex={0} onKeyDown={onKey}
          role="grid" aria-rowcount={nRows} aria-colcount={nCols}
          aria-label={`Cells of ${sheet.name}. Use arrow keys to move; the formula bar shows the selected cell.`}
        >
          <div className="grid-spacer">
            <div className="grid-window" role="presentation">
              {rows.flatMap((r) => cols.map((c) => {
                const k = key(r, c);
                const i = index.get(k);
                const dets = possessed.get(k);
                const isCur = r === cursor.row && c === cursor.col;
                const cls = ['cell'];
                if (dets) cls.push('possessed', ...[...dets].map((d) => `det-${d}`));
                if (outlined.has(k)) cls.push('outlined');
                if (isCur) cls.push('cursor');
                if (i !== undefined && sheet.formulas[i]) cls.push('has-formula');
                const text = i === undefined ? '' : sheet.display[i];
                const label = dets ? `${addr(r, c)} ${text}, possessed by ${[...dets].map((d) => DETECTOR_NAMES[d]).join(' and ')}` : undefined;
                return (
                  <div key={k} className={cls.join(' ')} role="gridcell" aria-label={label} aria-selected={isCur}
                    onClick={() => setCursor({ row: r, col: c })}>
                    {dets ? <span className="cell-icon" aria-hidden="true">{[...dets].map((d) => DETECTOR_ICONS[d]).join('')}</span> : null}
                    <span className="cell-text">{text}</span>
                  </div>
                );
              }))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
