import type ExcelJS from 'exceljs';
import { normalizeHHMM, runMinutes, sumPauseRecordsMinutes, type PauseRecord } from '../entries/model';
import {
  EMPTY_META,
  emptyMatrix,
  hasSplitRevenue,
  resolveTotalRevenue,
  type DayMeta,
  type Matrix,
  type Schedules,
} from './compute';
import { eachDateKeyInRange, isValidIsoDateKey } from './exportRange';

/**
 * RÀNG BUỘC LƯU TRỮ DUY NHẤT TRÊN GOOGLE DRIVE:
 * Chỉ lưu trữ và đồng bộ vào đúng file Bao_Cao_van_hanh_Mang_Truot.xlsx
 * nằm trong Folder "Web App VHMT" (1ZJjwdvmZs9znHacv0z8zLz39KNy4MrZ3).
 * Tuyệt đối không tạo hay lưu ở bất kỳ folder nào khác.
 */
export const DRIVE_FOLDER_ID = '1ZJjwdvmZs9znHacv0z8zLz39KNy4MrZ3';
export const DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/1ZJjwdvmZs9znHacv0z8zLz39KNy4MrZ3';
export const DRIVE_FILE_ID = '1V37-wjbXReWENypka8IevraROqNXJk73';
export const DRIVE_FILE_NAME = 'Bao_Cao_van_hanh_Mang_Truot.xlsx';

export interface ScheduleWithLogs {
  openTime: string;
  closeTime: string;
  pausedMinutes: number;
  pauseLogs?: PauseRecord[];
}

export type SchedulesWithLogs = Partial<Record<1 | 2 | 3, ScheduleWithLogs>>;

export interface DaySyncPayload {
  date: string;
  matrix: Matrix;
  totalPassengers: number;
  meta: DayMeta;
  schedules: Schedules | SchedulesWithLogs;
  closed: boolean;
}

export interface UpsertDayOptions {
  preserveHistorical?: boolean;
}

export interface ReconcileNonOperatingOptions {
  fromDate?: string;
  toDate?: string;
  fillMissingDates?: boolean;
}

const SLOTS_EXCEL = [
  { id: '0830', label: '08:30 - 10:00' },
  { id: '1000', label: '10:00 - 11:00' },
  { id: '1100', label: '11:00 - 12:00 (Cao điểm)' },
  { id: '1200', label: '12:00 - 13:00 (Cao điểm)' },
  { id: '1300', label: '13:00 - 14:00 (Cao điểm)' },
  { id: '1400', label: '14:00 - 15:00 (Cao điểm)' },
  { id: '1500', label: '15:00 - 16:00' },
  { id: '1600', label: '16:00 - 17:00' },
  { id: '1700', label: '17:00 - 18:00' },
  { id: '1800', label: '18:00 - 19:00' },
] as const;

const MATRIX_LINE_COLS = [
  { key: 'line1' as const, mang: 1 as const, s: 3, d: 4, p: 5 },
  { key: 'line2' as const, mang: 1 as const, s: 6, d: 7, p: 8 },
  { key: 'line3' as const, mang: 2 as const, s: 9, d: 10, p: 11 },
  { key: 'line4' as const, mang: 2 as const, s: 12, d: 13, p: 14 },
  { key: 'line5' as const, mang: 3 as const, s: 15, d: 16, p: 17 },
  { key: 'line6' as const, mang: 3 as const, s: 18, d: 19, p: 20 },
] as const;

const MATRIX_INPUT_COLS = [3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19] as const;
const MATRIX_PASSENGER_COLS = [5, 8, 11, 14, 17, 20] as const;

const COL_LETTERS = [
  '', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
  'AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH', 'AI', 'AJ', 'AK', 'AL', 'AM', 'AN',
];

function parseExcelDate(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'object' && val !== null && 'result' in val) {
    return parseExcelDate((val as { result: unknown }).result);
  }
  if (typeof val === 'string') {
    const m = val.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  return null;
}

function hhmmToExcelDate(hhmm: string | undefined): Date | null {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(1899, 11, 30, h ?? 0, m ?? 0, 0));
}

function minToExcelDate(min: number): Date | null {
  const v = Math.max(0, Math.round(Number(min) || 0));
  if (v <= 0) return null;
  const h = Math.floor(v / 60);
  const m = v % 60;
  return new Date(Date.UTC(1899, 11, 30, h, m, 0));
}

function cloneCellStyle(cell: ExcelJS.Cell): Partial<ExcelJS.Style> {
  return cell.style ? (JSON.parse(JSON.stringify(cell.style)) as Partial<ExcelJS.Style>) : {};
}

function cloneValueRecursive(val: unknown): unknown {
  if (val === null || val === undefined || typeof val !== 'object') {
    return val;
  }
  if (val instanceof Date) {
    return new Date(val.getTime());
  }
  if (Array.isArray(val)) {
    return val.map((item) => cloneValueRecursive(item));
  }
  const cloned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    cloned[k] = cloneValueRecursive(v);
  }
  return cloned;
}

function cloneRawValue(val: ExcelJS.CellValue): ExcelJS.CellValue {
  return cloneValueRecursive(val) as ExcelJS.CellValue;
}

function copyRowStyle(srcRow: ExcelJS.Row, dstRow: ExcelJS.Row, maxCol: number) {
  dstRow.height = srcRow.height;
  for (let c = 1; c <= maxCol; c++) {
    const sc = srcRow.getCell(c);
    const dc = dstRow.getCell(c);
    if (sc.style) {
      dc.style = JSON.parse(JSON.stringify(sc.style)) as ExcelJS.Style;
    }
  }
}

function shiftFormulaRowRefs(formula: string, fromRowThreshold: number, rowDelta: number): string {
  let out = '';
  let i = 0;
  while (i < formula.length) {
    if (formula[i] === '"') {
      const start = i;
      i++;
      while (i < formula.length) {
        if (formula[i] === '"') {
          if (formula[i + 1] === '"') {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      out += formula.slice(start, i);
      continue;
    }
    const nextQuote = formula.indexOf('"', i);
    const seg = nextQuote === -1 ? formula.slice(i) : formula.slice(i, nextQuote);
    i = nextQuote === -1 ? formula.length : nextQuote;
    out += seg.replace(
      /(?<![A-Za-z0-9_.$])(\$?[A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g,
      (match, col: string, rowAbs: string, rowStr: string) => {
        if (rowAbs === '$') return match;
        const rowNum = Number(rowStr);
        if (!Number.isFinite(rowNum) || rowNum < fromRowThreshold) return match;
        return `${col}${rowNum + rowDelta}`;
      },
    );
  }
  return out;
}

function shiftFormulaRowRange(
  formula: string,
  minRow: number,
  maxRow: number,
  rowDelta: number,
): string {
  if (rowDelta === 0) return formula;
  let out = '';
  let i = 0;
  while (i < formula.length) {
    if (formula[i] === '"') {
      const start = i;
      i++;
      while (i < formula.length) {
        if (formula[i] === '"') {
          if (formula[i + 1] === '"') {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      out += formula.slice(start, i);
      continue;
    }
    const nextQuote = formula.indexOf('"', i);
    const seg = nextQuote === -1 ? formula.slice(i) : formula.slice(i, nextQuote);
    i = nextQuote === -1 ? formula.length : nextQuote;
    out += seg.replace(
      /(?<![A-Za-z0-9_.$])(\$?[A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g,
      (match, col: string, rowAbs: string, rowStr: string) => {
        if (rowAbs === '$') return match;
        const rowNum = Number(rowStr);
        if (!Number.isFinite(rowNum) || rowNum < minRow || rowNum > maxRow) return match;
        return `${col}${rowNum + rowDelta}`;
      },
    );
  }
  return out;
}

function colLetterToNumber(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col;
}

function parseRangeBounds(ref: string): { c1: string; r1: number; c2: string; r2: number } | null {
  const m = ref.match(/^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/);
  if (!m) return null;
  return {
    c1: m[1]!,
    r1: Number(m[2]),
    c2: m[3] ?? m[1]!,
    r2: Number(m[4] ?? m[2]),
  };
}

function truncateWorksheetFromRow(ws: ExcelJS.Worksheet, fromRow: number): void {
  const internalRows = (ws as unknown as { _rows?: Array<unknown> })._rows;
  if (Array.isArray(internalRows) && internalRows.length >= fromRow) {
    internalRows.length = fromRow - 1;
  }
}

function ensureMergeRange(ws: ExcelJS.Worksheet, range: string): void {
  const merges = ws.model.merges ?? [];
  const target = parseRangeBounds(range);
  if (!target) return;
  const tMinC = Math.min(colLetterToNumber(target.c1), colLetterToNumber(target.c2));
  const tMaxC = Math.max(colLetterToNumber(target.c1), colLetterToNumber(target.c2));
  const tMinR = Math.min(target.r1, target.r2);
  const tMaxR = Math.max(target.r1, target.r2);

  for (const m of [...merges]) {
    const b = parseRangeBounds(m);
    if (!b) continue;
    const minC = Math.min(colLetterToNumber(b.c1), colLetterToNumber(b.c2));
    const maxC = Math.max(colLetterToNumber(b.c1), colLetterToNumber(b.c2));
    const minR = Math.min(b.r1, b.r2);
    const maxR = Math.max(b.r1, b.r2);
    if (minC <= tMaxC && maxC >= tMinC && minR <= tMaxR && maxR >= tMinR) {
      try {
        ws.unMergeCells(m);
      } catch {
        // ignore if already unmerged
      }
    }
  }
  try {
    ws.unMergeCells(range);
  } catch {
    // ignore if not merged
  }
  ws.mergeCells(range);
}

interface SharedFormulaMasterValue {
  shareType: 'shared';
  formula: string;
  ref?: string;
  result?: ExcelJS.CellFormulaValue['result'];
}

function isSharedFormulaMaster(v: unknown): v is SharedFormulaMasterValue {
  if (!v || typeof v !== 'object') return false;
  const obj = v as Record<string, unknown>;
  return obj.shareType === 'shared' && typeof obj.formula === 'string';
}

function detachSharedFormulaMaster(ws: ExcelJS.Worksheet, rowIdx: number, colIdx: number): void {
  const masterCell = ws.getRow(rowIdx).getCell(colIdx);
  const v = masterCell.value;
  if (!isSharedFormulaMaster(v)) return;

  const masterAddr = masterCell.address;
  const bounds = typeof v.ref === 'string' ? parseRangeBounds(v.ref) : null;
  const minR = bounds ? Math.min(bounds.r1, bounds.r2) : 1;
  const maxR = bounds ? Math.max(bounds.r1, bounds.r2) : ws.rowCount;
  const minC = bounds ? Math.min(colLetterToNumber(bounds.c1), colLetterToNumber(bounds.c2)) : 1;
  const maxC = bounds ? Math.max(colLetterToNumber(bounds.c1), colLetterToNumber(bounds.c2)) : ws.columnCount;

  for (let r = minR; r <= maxR; r++) {
    const row = ws.getRow(r);
    for (let c = minC; c <= maxC; c++) {
      if (r === rowIdx && c === colIdx) continue;
      const slaveCell = row.getCell(c);
      const sv = slaveCell.value;
      if (sv && typeof sv === 'object' && 'sharedFormula' in sv && sv.sharedFormula === masterAddr) {
        const plainFormula = slaveCell.formula;
        const existingResult = slaveCell.result;
        if (typeof plainFormula === 'string' && plainFormula.length > 0) {
          slaveCell.value = {
            formula: plainFormula,
            ...(existingResult !== undefined ? { result: existingResult } : {}),
          } as ExcelJS.CellFormulaValue;
        }
      }
    }
  }

  const masterResult = masterCell.result;
  masterCell.value = {
    formula: v.formula,
    ...(masterResult !== undefined ? { result: masterResult } : {}),
  } as ExcelJS.CellFormulaValue;
}

/**
 * Chuyển đổi toàn bộ sharedFormula (master + slave) trên worksheet thành công thức độc lập
 * trước khi xóa/nén dòng để ExcelJS không làm hỏng tham chiếu.
 */
export function detachAllSharedFormulas(ws: ExcelJS.Worksheet): void {
  const masters: Array<{ row: number; col: number; formula: string; result: ExcelJS.CellFormulaValue['result'] }> = [];

  ws.eachRow({ includeEmpty: false }, (row, r) => {
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      const v = cell.value;
      if (!v || typeof v !== 'object') return;
      if (isSharedFormulaMaster(v)) {
        masters.push({ row: r, col: c, formula: v.formula, result: cell.result });
      } else if ('sharedFormula' in v && typeof v.sharedFormula === 'string') {
        const plainFormula = cell.formula;
        const existingResult = cell.result;
        if (typeof plainFormula === 'string' && plainFormula.length > 0) {
          cell.value = {
            formula: plainFormula,
            ...(existingResult !== undefined ? { result: existingResult } : {}),
          } as ExcelJS.CellFormulaValue;
        } else {
          cell.value = existingResult !== undefined ? (existingResult as ExcelJS.CellValue) : null;
        }
      }
    });
  });

  for (const m of masters) {
    ws.getRow(m.row).getCell(m.col).value = {
      formula: m.formula,
      ...(m.result !== undefined ? { result: m.result } : {}),
    } as ExcelJS.CellFormulaValue;
  }
}

function setCellValueSafely(
  ws: ExcelJS.Worksheet,
  rowIdx: number,
  colIdx: number,
  value: ExcelJS.CellValue,
): void {
  detachSharedFormulaMaster(ws, rowIdx, colIdx);
  ws.getRow(rowIdx).getCell(colIdx).value = value;
}

function shiftWorksheetAfterSplice(
  ws: ExcelJS.Worksheet,
  insertAt: number,
  rowDelta: number,
  minColCount = 1,
): void {
  const colCount = Math.max(ws.columnCount, minColCount);
  const movedMasters = new Map<string, string>();
  const splitMasters: Array<{
    row: number;
    col: number;
    oldAddr: string;
    bounds: { c1: string; r1: number; c2: string; r2: number };
    value: SharedFormulaMasterValue;
  }> = [];

  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      const v = cell.value;
      if (isSharedFormulaMaster(v)) {
        const colLetter = cell.address.replace(/\d+$/, '');
        if (r >= insertAt + rowDelta) {
          const oldAddr = `${colLetter}${r - rowDelta}`;
          const newAddr = cell.address;
          movedMasters.set(oldAddr, newAddr);
          cell.value = {
            ...v,
            formula: shiftFormulaRowRefs(v.formula, insertAt, rowDelta),
            ...(typeof v.ref === 'string'
              ? { ref: shiftFormulaRowRefs(v.ref, insertAt, rowDelta) }
              : {}),
          } as unknown as ExcelJS.CellValue;
        } else if (r < insertAt && typeof v.ref === 'string') {
          const bounds = parseRangeBounds(v.ref);
          if (bounds && bounds.r2 >= insertAt) {
            splitMasters.push({
              row: r,
              col: c,
              oldAddr: cell.address,
              bounds,
              value: v,
            });
          }
        }
      }
    }
  }

  const splitMasterAddrs = new Set(splitMasters.map((m) => m.oldAddr));

  for (let r = insertAt + rowDelta; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      const v = cell.value;
      if (!v || typeof v !== 'object') continue;
      if ('sharedFormula' in v && typeof v.sharedFormula === 'string') {
        const mapped = movedMasters.get(v.sharedFormula);
        if (mapped) {
          cell.value = {
            ...v,
            sharedFormula: mapped,
          };
        } else if (splitMasterAddrs.has(v.sharedFormula)) {
          const plainFormula = cell.formula;
          cell.value = {
            formula: plainFormula,
            ...(v.result !== undefined ? { result: v.result } : {}),
          } as ExcelJS.CellFormulaValue;
        }
      } else if (
        'formula' in v &&
        typeof v.formula === 'string' &&
        !isSharedFormulaMaster(v)
      ) {
        cell.value = {
          ...v,
          formula: shiftFormulaRowRefs(v.formula, insertAt, rowDelta),
        };
      }
    }
  }

  for (const sm of splitMasters) {
    const cell = ws.getRow(sm.row).getCell(sm.col);
    const newEndRow = insertAt - 1;
    if (newEndRow < sm.row || (newEndRow === sm.row && sm.bounds.c1 === sm.bounds.c2)) {
      cell.value = {
        formula: sm.value.formula,
        ...(sm.value.result !== undefined ? { result: sm.value.result } : {}),
      } as ExcelJS.CellFormulaValue;
    } else {
      cell.value = {
        ...sm.value,
        ref: `${sm.bounds.c1}${sm.bounds.r1}:${sm.bounds.c2}${newEndRow}`,
      } as unknown as ExcelJS.CellValue;
    }
  }

  const merges = [...(ws.model.merges ?? [])];
  const toShift: Array<{ orig: string; shifted: string }> = [];
  for (const m of merges) {
    const b = parseRangeBounds(m);
    if (b && b.r1 >= insertAt) {
      toShift.push({
        orig: m,
        shifted: `${b.c1}${b.r1 + rowDelta}:${b.c2}${b.r2 + rowDelta}`,
      });
    }
  }
  for (const item of toShift) {
    ws.unMergeCells(item.orig);
  }
  for (const item of toShift) {
    ws.mergeCells(item.shifted);
  }
}

export const CLOSED_CHUTE_MARKER = 'SLOSE';
export const PER_CHUTE_CLOSED_MARKER = 'CLOSE';

const CHUTE_MATRIX_PASSENGER_COLS: Record<1 | 2 | 3, readonly [number, number]> = {
  1: [5, 8],
  2: [11, 14],
  3: [17, 20],
};

const PASSENGER_COL_TO_CHUTE: Record<number, 1 | 2 | 3> = {
  5: 1,
  8: 1,
  11: 2,
  14: 2,
  17: 3,
  20: 3,
};

function isClosedMarker(v: unknown): boolean {
  return v === CLOSED_CHUTE_MARKER || v === PER_CHUTE_CLOSED_MARKER;
}

const DEFAULT_THIN_BORDER: Partial<ExcelJS.Borders> = {
  left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
};

const SLOSE_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFF0000' },
  bgColor: { argb: 'FFFF0000' },
};

const OPEN_RUN_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFFFDF0' },
  bgColor: { argb: 'FFFFFDF0' },
};

const MATRIX_SUM_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFE2E8F0' },
  bgColor: { argb: 'FFE2E8F0' },
};

const SUMMARY_REV_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFECFDF5' },
  bgColor: { argb: 'FFECFDF5' },
};

function setCellNumFmt(cell: ExcelJS.Cell, numFmt: string): void {
  if (cell.numFmt === numFmt) return;
  cell.style = {
    ...cloneCellStyle(cell),
    numFmt,
  };
}

function getBorderOrDefault(base: Partial<ExcelJS.Style>): Partial<ExcelJS.Borders> {
  return base.border && Object.keys(base.border).length > 0
    ? base.border
    : (JSON.parse(JSON.stringify(DEFAULT_THIN_BORDER)) as Partial<ExcelJS.Borders>);
}

function applyClosedSloseCell(cell: ExcelJS.Cell, marker: string = CLOSED_CHUTE_MARKER): void {
  detachSharedFormulaMaster(cell.worksheet, Number(cell.row), Number(cell.col));
  const base = cloneCellStyle(cell);
  const existingBorder = getBorderOrDefault(base);
  cell.value = marker;
  cell.style = {
    ...base,
    numFmt: 'General',
    fill: JSON.parse(JSON.stringify(SLOSE_FILL)) as ExcelJS.Fill,
    font: { bold: false, italic: true, color: { argb: 'FF212529' }, size: 10, name: 'Quattrocento Sans' },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: existingBorder,
  };
}

function applyOpenRunCellStyle(cell: ExcelJS.Cell): void {
  const base = cloneCellStyle(cell);
  const existingBorder = getBorderOrDefault(base);
  cell.style = {
    ...base,
    numFmt: 'hh:mm',
    fill: JSON.parse(JSON.stringify(OPEN_RUN_FILL)) as ExcelJS.Fill,
    font: { bold: true, italic: false, color: { argb: 'FF212529' }, size: 10, name: 'Quattrocento Sans' },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: existingBorder,
  };
}

function applyOpenMatrixSumCellStyle(cell: ExcelJS.Cell): void {
  const base = cloneCellStyle(cell);
  const existingBorder = getBorderOrDefault(base);
  cell.style = {
    ...base,
    numFmt: '#,##0',
    fill: JSON.parse(JSON.stringify(MATRIX_SUM_FILL)) as ExcelJS.Fill,
    font: { bold: true, italic: false, color: { argb: 'FF0F172A' }, size: 10, name: 'Quattrocento Sans' },
    alignment: { horizontal: 'right', vertical: 'middle' },
    border: existingBorder,
  };
}

function applyOpenSummaryRevenueCellStyle(cell: ExcelJS.Cell): void {
  const base = cloneCellStyle(cell);
  const existingBorder = getBorderOrDefault(base);
  cell.style = {
    ...base,
    numFmt: '#,##0',
    fill: JSON.parse(JSON.stringify(SUMMARY_REV_FILL)) as ExcelJS.Fill,
    font: { bold: true, italic: false, color: { argb: 'FF0B4632' }, size: 10, name: 'Quattrocento Sans' },
    alignment: { horizontal: 'right', vertical: 'middle' },
    border: existingBorder,
  };
}

function applyOpenSummaryPerChuteRevenueCellStyle(cell: ExcelJS.Cell): void {
  const base = cloneCellStyle(cell);
  const existingBorder = getBorderOrDefault(base);
  const nextStyle: Partial<ExcelJS.Style> = {
    ...base,
    numFmt: '#,##0',
    font: { bold: false, italic: false, color: { argb: 'FF212529' }, size: 10, name: 'Quattrocento Sans' },
    alignment: { horizontal: 'right', vertical: 'middle' },
    border: existingBorder,
  };
  delete nextStyle.fill;
  cell.style = nextStyle;
}

function isValidChuteSchedule(sch: { openTime?: string; closeTime?: string } | undefined): boolean {
  if (!sch) return false;
  const openTime = sch.openTime ? (normalizeHHMM(sch.openTime) ?? '') : '';
  const closeTime = sch.closeTime ? (normalizeHHMM(sch.closeTime) ?? '') : '';
  if (!openTime || !closeTime || openTime === '00:00' || closeTime === '00:00') return false;
  const oDate = hhmmToExcelDate(openTime);
  const cDate = hhmmToExcelDate(closeTime);
  return Boolean(oDate && cDate && cDate.getTime() > oDate.getTime());
}

function excelTimeCellMinutes(raw: unknown): number | null {
  let v = raw;
  if (v && typeof v === 'object' && 'result' in v) {
    v = (v as { result: unknown }).result;
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const mins = v.getUTCHours() * 60 + v.getUTCMinutes() + Math.round(v.getUTCSeconds() / 60);
    return mins > 0 ? mins : null;
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1) {
    const mins = Math.round(v * 1440);
    return mins > 0 ? mins : null;
  }
  if (typeof v === 'string') {
    const norm = normalizeHHMM(v.trim());
    if (!norm || norm === '00:00') return null;
    const [h, m] = norm.split(':').map(Number);
    const mins = (h ?? 0) * 60 + (m ?? 0);
    return mins > 0 ? mins : null;
  }
  return null;
}

function isExcelChuteOpenOnSchedRow(row: ExcelJS.Row, base: number): boolean {
  const oMin = excelTimeCellMinutes(row.getCell(base + 2).value);
  const cMin = excelTimeCellMinutes(row.getCell(base + 3).value);
  return oMin !== null && cMin !== null && cMin > oMin;
}

function getCellFillArgb(cell: ExcelJS.Cell): string | undefined {
  const fill = cell.fill as ExcelJS.FillPattern | undefined;
  return fill?.fgColor?.argb;
}

function numCellVal(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object' && 'result' in v) {
    const res = (v as { result: unknown }).result;
    if (typeof res === 'number' && Number.isFinite(res)) return res;
  }
  return 0;
}

function isCoasterOperatingInSlot(
  sch: ScheduleWithLogs | undefined,
  slotId: string,
): boolean {
  if (!sch || !sch.openTime || !sch.closeTime) return false;
  const slotDef = SLOTS_EXCEL.find((s) => s.id === slotId);
  if (!slotDef) return false;
  const m = slotDef.label.match(/^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})/);
  if (!m) return false;
  const slotStart = m[1]!;
  const slotEnd = m[2]!;

  const toMin = (t: string) => {
    const [h, min] = t.split(':').map(Number);
    return (h ?? 0) * 60 + (min ?? 0);
  };

  const oMin = toMin(sch.openTime);
  const cMin = toMin(sch.closeTime);
  const sStartMin = toMin(slotStart);
  const sEndMin = toMin(slotEnd);

  if (cMin <= oMin) return false;
  return oMin < sEndMin && cMin > sStartMin;
}

/**
 * Xác định ngày không vận hành:
 * - Không có Doanh thu tại quầy (`resolveTotalRevenue(meta) <= 0`), HOẶC
 * - Không có dữ liệu vận hành (`totalPassengers <= 0` và không có lượt xe / giờ mở đóng cửa máng hợp lệ).
 */
export function isNonOperatingPayload(payload: DaySyncPayload): boolean {
  const totalRevenue = resolveTotalRevenue(payload.meta);
  if (totalRevenue <= 0) return true;

  const totalPassengers = Number(payload.totalPassengers) || 0;
  if (totalPassengers > 0) return false;

  for (const slot of SLOTS_EXCEL) {
    const sr = payload.matrix?.[slot.id];
    if (!sr) continue;
    for (const lc of MATRIX_LINE_COLS) {
      const cell = sr[lc.key];
      if ((cell?.rides ?? 0) > 0 || (cell?.passengers ?? 0) > 0) {
        return false;
      }
    }
  }

  for (const mangId of [1, 2, 3] as const) {
    const sch = (payload.schedules as SchedulesWithLogs)?.[mangId];
    if (isValidChuteSchedule(sch)) {
      return false;
    }
  }

  return true;
}

function createEmptyClosedPayload(date: string): DaySyncPayload {
  return {
    date,
    matrix: emptyMatrix(),
    totalPassengers: 0,
    meta: { ...EMPTY_META },
    schedules: {},
    closed: false,
  };
}

function hasAnyScheduleHours(schedules: Schedules | SchedulesWithLogs | undefined): boolean {
  if (!schedules) return false;
  for (const mangId of [1, 2, 3] as const) {
    const sch = (schedules as SchedulesWithLogs)[mangId];
    if (sch && (normalizeHHMM(sch.openTime) || normalizeHHMM(sch.closeTime))) {
      return true;
    }
  }
  return false;
}

function hasAnyPauseLogs(schedules: Schedules | SchedulesWithLogs | undefined): boolean {
  if (!schedules) return false;
  for (const mangId of [1, 2, 3] as const) {
    const sch = (schedules as SchedulesWithLogs)[mangId];
    if (sch?.pauseLogs && sch.pauseLogs.length > 0) {
      return true;
    }
  }
  return false;
}

function isRowWithNonNullData(row: ExcelJS.Row, fromCol: number, toCol: number): boolean {
  for (let c = fromCol; c <= toCol; c++) {
    const v = row.getCell(c).value;
    if (v !== null && v !== undefined && v !== '') return true;
  }
  return false;
}

function writeClosedMatrixBlock(
  wsMatrix: ExcelJS.Worksheet,
  startRow: number,
  date: string,
  skipMergeCheck = false,
): void {
  const dateObj = new Date(`${date}T00:00:00.000Z`);
  for (let i = 0; i < SLOTS_EXCEL.length; i++) {
    const r = startRow + i;
    const row = wsMatrix.getRow(r);
    const slot = SLOTS_EXCEL[i]!;
    setCellValueSafely(wsMatrix, r, 1, dateObj);
    setCellNumFmt(row.getCell(1), 'dd/mm/yyyy');
    setCellValueSafely(wsMatrix, r, 2, slot.label);

    for (const lc of MATRIX_LINE_COLS) {
      const sColLet = COL_LETTERS[lc.s]!;
      const dColLet = COL_LETTERS[lc.d]!;
      setCellValueSafely(wsMatrix, r, lc.s, null);
      setCellValueSafely(wsMatrix, r, lc.d, null);
      setCellValueSafely(wsMatrix, r, lc.p, {
        formula: `IF(COUNT(${sColLet}${r}:${dColLet}${r})>0, ${sColLet}${r}+${dColLet}${r}*2, "")`,
        result: '',
      });
    }
  }

  const sumR = startRow + 10;
  const sumRow = wsMatrix.getRow(sumR);
  setCellValueSafely(wsMatrix, sumR, 1, dateObj);
  setCellNumFmt(sumRow.getCell(1), 'dd/mm/yyyy');
  setCellValueSafely(wsMatrix, sumR, 2, 'Tổng');

  for (const c of MATRIX_INPUT_COLS) {
    const colLet = COL_LETTERS[c]!;
    setCellValueSafely(wsMatrix, sumR, c, {
      formula: `IF(COUNT(${colLet}${startRow}:${colLet}${sumR - 1})>0, SUM(${colLet}${startRow}:${colLet}${sumR - 1}), "")`,
      result: '',
    });
  }

  for (const c of MATRIX_PASSENGER_COLS) {
    applyClosedSloseCell(sumRow.getCell(c));
  }

  if (skipMergeCheck) {
    wsMatrix.mergeCells(`A${startRow}:A${sumR}`);
  } else {
    ensureMergeRange(wsMatrix, `A${startRow}:A${sumR}`);
  }
}

function updateSummaryTotalsRow(wsSummary: ExcelJS.Worksheet, totalRowIdx: number): void {
  const lastDataRow = totalRowIdx - 1;
  setCellValueSafely(wsSummary, totalRowIdx, 1, 'Tổng cộng');

  const calcSum = (col: number) => {
    let sum = 0;
    for (let r = 3; r <= lastDataRow; r++) {
      const v = wsSummary.getRow(r).getCell(col).value;
      const val =
        typeof v === 'number'
          ? v
          : v && typeof v === 'object' && 'result' in v && typeof v.result === 'number'
            ? v.result
            : 0;
      sum += val;
    }
    return sum;
  };

  if (lastDataRow < 3) {
    for (const c of [2, 3, 5, 6, 7, 8, 9, 10, 11]) {
      setCellValueSafely(wsSummary, totalRowIdx, c, 0);
    }
    setCellValueSafely(wsSummary, totalRowIdx, 4, {
      formula: `IF(C${totalRowIdx}>0, B${totalRowIdx}/C${totalRowIdx}, 0)`,
      result: 0,
    });
    return;
  }

  const sumB = calcSum(2);
  const sumC = calcSum(3);

  setCellValueSafely(wsSummary, totalRowIdx, 2, { formula: `SUM(B3:B${lastDataRow})`, result: sumB });
  setCellValueSafely(wsSummary, totalRowIdx, 3, { formula: `SUM(C3:C${lastDataRow})`, result: sumC });
  setCellValueSafely(wsSummary, totalRowIdx, 4, {
    formula: `IF(C${totalRowIdx}>0, B${totalRowIdx}/C${totalRowIdx}, 0)`,
    result: sumC > 0 ? sumB / sumC : 0,
  });
  for (let c = 5; c <= 11; c++) {
    const cl = COL_LETTERS[c]!;
    setCellValueSafely(wsSummary, totalRowIdx, c, {
      formula: `SUM(${cl}3:${cl}${lastDataRow})`,
      result: calcSum(c),
    });
  }
}

/**
 * Cập nhật hoặc chèn dữ liệu của một ngày vào đúng 3 Sheet chuẩn của file Bao_Cao_van_hanh_Mang_Truot.xlsx:
 * 1. MA TRẬN GIỜ
 * 2. Báo Cáo Tổng Hợp
 * 3. Thời gian vận hành
 */
export function upsertDayIntoExcelWorkbook(
  wb: ExcelJS.Workbook,
  payload: DaySyncPayload,
  options?: UpsertDayOptions,
): void {
  const { date, matrix, totalPassengers, meta, schedules } = payload;
  const preserveHistorical = options?.preserveHistorical === true;
  const dateObj = new Date(`${date}T00:00:00.000Z`);
  const totalRevenue = resolveTotalRevenue(meta);
  const hasCounterRevenue = totalRevenue > 0;
  const nonOperating = isNonOperatingPayload(payload);

  // Xác định trạng thái vận hành từng máng (1, 2, 3) cho ngày có hoạt động
  const wsSched = wb.getWorksheet('Thời gian vận hành');
  const payloadChuteOpen: Record<1 | 2 | 3, boolean> = {
    1: isValidChuteSchedule((schedules as SchedulesWithLogs)?.[1]),
    2: isValidChuteSchedule((schedules as SchedulesWithLogs)?.[2]),
    3: isValidChuteSchedule((schedules as SchedulesWithLogs)?.[3]),
  };
  let existingSchedChuteOpen: Record<1 | 2 | 3, boolean> = { 1: false, 2: false, 3: false };
  if (wsSched) {
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const row = wsSched.getRow(r);
      if (parseExcelDate(row.getCell(1).value) === date) {
        existingSchedChuteOpen = {
          1: isExcelChuteOpenOnSchedRow(row, 0),
          2: isExcelChuteOpenOnSchedRow(row, 13),
          3: isExcelChuteOpenOnSchedRow(row, 26),
        };
        break;
      }
    }
  }
  const payloadHasAnyChuteHours = payloadChuteOpen[1] || payloadChuteOpen[2] || payloadChuteOpen[3];
  const existingHasAnyChuteHours =
    existingSchedChuteOpen[1] || existingSchedChuteOpen[2] || existingSchedChuteOpen[3];
  let chuteOpen: Record<1 | 2 | 3, boolean> = { 1: true, 2: true, 3: true };
  let hasAtLeastOneChuteWithHours = false;
  if (!nonOperating) {
    if (payloadHasAnyChuteHours) {
      chuteOpen = payloadChuteOpen;
      hasAtLeastOneChuteWithHours = true;
    } else if (preserveHistorical && existingHasAnyChuteHours) {
      chuteOpen = existingSchedChuteOpen;
      hasAtLeastOneChuteWithHours = true;
    }
  }

  // Kiểm tra dữ liệu lịch sử hiện hữu trên Báo Cáo Tổng Hợp trước khi ghi đè
  const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp');
  let existingSummaryRev = 0;
  let existingSummaryHasPerChute = false;
  let existingSummaryB = 0;
  let existingSummaryC = 0;
  let existingSummaryE = 0;
  let existingSummaryG = 0;
  let existingSummaryH = 0;
  let existingSummaryI = 0;
  let existingSummaryJ = 0;

  if (wsSummary) {
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const v1 = wsSummary.getRow(r).getCell(1).value;
      if (String(v1 ?? '').trim() === 'Tổng cộng') break;
      if (parseExcelDate(v1) === date) {
        const sr = wsSummary.getRow(r);
        existingSummaryB = numCellVal(sr.getCell(2).value);
        existingSummaryC = numCellVal(sr.getCell(3).value);
        existingSummaryE = numCellVal(sr.getCell(5).value);
        existingSummaryG = numCellVal(sr.getCell(7).value);
        existingSummaryH = numCellVal(sr.getCell(8).value);
        existingSummaryI = numCellVal(sr.getCell(9).value);
        existingSummaryJ = numCellVal(sr.getCell(10).value);
        const k = numCellVal(sr.getCell(11).value);
        existingSummaryHasPerChute = existingSummaryH > 0 || existingSummaryI > 0 || existingSummaryJ > 0;
        existingSummaryRev = k > 0 ? k : existingSummaryH + existingSummaryI + existingSummaryJ;
        break;
      }
    }
  }

  // Nếu là stub rỗng (chưa chốt, 0 khách, 0 doanh thu) trên một ngày lịch sử đã có doanh thu thật trên Drive -> bảo toàn toàn vẹn
  const skipHistoricalOperatingDay =
    preserveHistorical &&
    nonOperating &&
    !payload.closed &&
    totalPassengers <= 0 &&
    existingSummaryRev > 0;

  if (skipHistoricalOperatingDay) {
    return;
  }

  // 1. Sheet: MA TRẬN GIỜ
  const wsMatrix = wb.getWorksheet('MA TRẬN GIỜ');
  if (wsMatrix) {
    let matrixStartRow = -1;
    let insertStartRow = -1;
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      const d = parseExcelDate(wsMatrix.getRow(r).getCell(1).value);
      if (d === date) {
        matrixStartRow = r;
        break;
      }
      if (d !== null && d > date && insertStartRow === -1) {
        insertStartRow = r;
      }
    }
    const existedMatrixBlock = matrixStartRow !== -1;
    if (matrixStartRow === -1) {
      if (insertStartRow !== -1) {
        wsMatrix.spliceRows(insertStartRow, 0, ...new Array(11).fill([]));
        shiftWorksheetAfterSplice(wsMatrix, insertStartRow, 11, 20);
        matrixStartRow = insertStartRow;
      } else {
        matrixStartRow = Math.max(4, wsMatrix.rowCount + 1);
      }
      const prevStart = matrixStartRow > 14 ? matrixStartRow - 11 : matrixStartRow + 11;
      for (let i = 0; i < 11; i++) {
        const newRow = wsMatrix.getRow(matrixStartRow + i);
        if (prevStart >= 4 && prevStart + i <= wsMatrix.rowCount) {
          copyRowStyle(wsMatrix.getRow(prevStart + i), newRow, 20);
        }
      }
    }

    let existingMatrixHasRides = false;
    if (preserveHistorical && existedMatrixBlock && !nonOperating && totalPassengers <= 0) {
      for (let r = matrixStartRow; r < matrixStartRow + 10; r++) {
        const row = wsMatrix.getRow(r);
        for (const c of MATRIX_INPUT_COLS) {
          if (numCellVal(row.getCell(c).value) > 0) {
            existingMatrixHasRides = true;
            break;
          }
        }
        if (existingMatrixHasRides) break;
      }
    }

    if (preserveHistorical && existingMatrixHasRides) {
      if (hasAtLeastOneChuteWithHours) {
        const sumRow = wsMatrix.getRow(matrixStartRow + 10);
        for (const m of [1, 2, 3] as const) {
          if (!chuteOpen[m]) {
            for (const c of CHUTE_MATRIX_PASSENGER_COLS[m]) {
              applyClosedSloseCell(sumRow.getCell(c), PER_CHUTE_CLOSED_MARKER);
            }
          }
        }
      }
      ensureMergeRange(wsMatrix, `A${matrixStartRow}:A${matrixStartRow + 10}`);
    } else if (nonOperating) {
      writeClosedMatrixBlock(wsMatrix, matrixStartRow, date);
    } else {
      for (let i = 0; i < SLOTS_EXCEL.length; i++) {
        const r = matrixStartRow + i;
        const row = wsMatrix.getRow(r);
        const slot = SLOTS_EXCEL[i]!;
        setCellValueSafely(wsMatrix, r, 1, dateObj);
        setCellNumFmt(row.getCell(1), 'dd/mm/yyyy');
        setCellValueSafely(wsMatrix, r, 2, slot.label);

        const slotRow = matrix[slot.id];
        for (const lc of MATRIX_LINE_COLS) {
          const cellData = slotRow?.[lc.key] ?? { single: 0, double: 0, rides: 0, passengers: 0 };
          const sColLet = COL_LETTERS[lc.s]!;
          const dColLet = COL_LETTERS[lc.d]!;
          const sch = (schedules as SchedulesWithLogs)[lc.mang];
          const isOperating = isCoasterOperatingInSlot(sch, slot.id);

          if (cellData.rides > 0) {
            setCellValueSafely(wsMatrix, r, lc.s, cellData.single);
            setCellValueSafely(wsMatrix, r, lc.d, cellData.double);
            setCellValueSafely(wsMatrix, r, lc.p, {
              formula: `IF(COUNT(${sColLet}${r}:${dColLet}${r})>0, ${sColLet}${r}+${dColLet}${r}*2, "")`,
              result: cellData.passengers,
            });
          } else if (isOperating) {
            setCellValueSafely(wsMatrix, r, lc.s, 0);
            setCellValueSafely(wsMatrix, r, lc.d, 0);
            setCellValueSafely(wsMatrix, r, lc.p, {
              formula: `IF(COUNT(${sColLet}${r}:${dColLet}${r})>0, ${sColLet}${r}+${dColLet}${r}*2, "")`,
              result: 0,
            });
          } else {
            setCellValueSafely(wsMatrix, r, lc.s, null);
            setCellValueSafely(wsMatrix, r, lc.d, null);
            setCellValueSafely(wsMatrix, r, lc.p, {
              formula: `IF(COUNT(${sColLet}${r}:${dColLet}${r})>0, ${sColLet}${r}+${dColLet}${r}*2, "")`,
              result: '',
            });
          }
        }
      }

      const sumR = matrixStartRow + 10;
      const sumRow = wsMatrix.getRow(sumR);
      setCellValueSafely(wsMatrix, sumR, 1, dateObj);
      setCellNumFmt(sumRow.getCell(1), 'dd/mm/yyyy');
      setCellValueSafely(wsMatrix, sumR, 2, 'Tổng');
      for (let c = 3; c <= 20; c++) {
        const chuteForCol = PASSENGER_COL_TO_CHUTE[c];
        if (chuteForCol && hasAtLeastOneChuteWithHours && !chuteOpen[chuteForCol]) {
          applyClosedSloseCell(sumRow.getCell(c), PER_CHUTE_CLOSED_MARKER);
          continue;
        }
        const colLet = COL_LETTERS[c]!;
        let colSum = 0;
        let hasAny = false;
        for (let rr = matrixStartRow; rr < sumR; rr++) {
          const v = wsMatrix.getRow(rr).getCell(c).value;
          const num =
            typeof v === 'number'
              ? v
              : v && typeof v === 'object' && 'result' in v && typeof v.result === 'number'
                ? v.result
                : null;
          if (num !== null) {
            colSum += num;
            hasAny = true;
          }
        }
        const cell = sumRow.getCell(c);
        if ((MATRIX_PASSENGER_COLS as readonly number[]).includes(c) && (isClosedMarker(cell.value) || getCellFillArgb(cell) === 'FFFF0000')) {
          applyOpenMatrixSumCellStyle(cell);
        }
        setCellValueSafely(wsMatrix, sumR, c, {
          formula: `IF(COUNT(${colLet}${matrixStartRow}:${colLet}${sumR - 1})>0, SUM(${colLet}${matrixStartRow}:${colLet}${sumR - 1}), "")`,
          result: hasAny ? colSum : '',
        });
      }
      ensureMergeRange(wsMatrix, `A${matrixStartRow}:A${sumR}`);
    }
  }

  // 2. Sheet: Báo Cáo Tổng Hợp
  if (wsSummary) {
    let summaryRowIdx = -1;
    let totalRowIdx = Math.max(3, wsSummary.rowCount);
    let insertIdx = -1;
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const v1 = wsSummary.getRow(r).getCell(1).value;
      if (String(v1 ?? '').trim() === 'Tổng cộng') {
        totalRowIdx = r;
        break;
      }
      const d = parseExcelDate(v1);
      if (d === date && summaryRowIdx === -1) {
        summaryRowIdx = r;
      } else if (d !== null && d > date && insertIdx === -1) {
        insertIdx = r;
      }
    }

    if (summaryRowIdx === -1) {
      const targetIdx = insertIdx !== -1 ? insertIdx : totalRowIdx;
      wsSummary.spliceRows(targetIdx, 0, []);
      shiftWorksheetAfterSplice(wsSummary, targetIdx, 1, 11);
      summaryRowIdx = targetIdx;
      totalRowIdx++;
      const styleSrcRow = summaryRowIdx > 3 ? summaryRowIdx - 1 : summaryRowIdx + 1;
      if (styleSrcRow < totalRowIdx) {
        copyRowStyle(wsSummary.getRow(styleSrcRow), wsSummary.getRow(summaryRowIdx), 11);
      }
    }

    const sRow = wsSummary.getRow(summaryRowIdx);
    const effectiveB =
      preserveHistorical && totalPassengers === 0 && existingSummaryB > 0 && (hasCounterRevenue || existingSummaryRev > 0)
        ? existingSummaryB
        : totalPassengers;
    const effectiveC =
      preserveHistorical && meta.cableCarVisitors <= 0 && existingSummaryC > 0
        ? existingSummaryC
        : meta.cableCarVisitors > 0
          ? meta.cableCarVisitors
          : null;
    const effectiveE =
      preserveHistorical && meta.paidGateVisitors <= 0 && existingSummaryE > 0 && (hasCounterRevenue || existingSummaryRev > 0)
        ? existingSummaryE
        : meta.paidGateVisitors > 0
          ? meta.paidGateVisitors
          : null;
    const effectiveG =
      preserveHistorical && meta.nightComboVisitors <= 0 && existingSummaryG > 0 && (hasCounterRevenue || existingSummaryRev > 0)
        ? existingSummaryG
        : meta.nightComboVisitors > 0
          ? meta.nightComboVisitors
          : null;

    setCellValueSafely(wsSummary, summaryRowIdx, 1, dateObj);
    setCellNumFmt(sRow.getCell(1), 'dd/mm/yyyy');
    setCellValueSafely(wsSummary, summaryRowIdx, 2, effectiveB);
    setCellValueSafely(wsSummary, summaryRowIdx, 3, effectiveC);
    const cNum = effectiveC ?? 0;
    setCellValueSafely(wsSummary, summaryRowIdx, 4, {
      formula: `IF(AND(ISNUMBER(B${summaryRowIdx}), ISNUMBER(C${summaryRowIdx}), C${summaryRowIdx}>0), B${summaryRowIdx}/C${summaryRowIdx}, "")`,
      result: cNum > 0 ? effectiveB / cNum : '',
    });
    setCellValueSafely(wsSummary, summaryRowIdx, 5, effectiveE);
    if (date >= '2026-02-12') {
      const eNum = effectiveE ?? 0;
      const fResult =
        eNum > 0
          ? Math.max(0, effectiveB - eNum)
          : meta.freeGateVisitors > 0
            ? meta.freeGateVisitors
            : '';
      const fallbackExpr = meta.freeGateVisitors > 0 && eNum <= 0 ? String(meta.freeGateVisitors) : '""';
      setCellValueSafely(wsSummary, summaryRowIdx, 6, {
        formula: `IF(AND(ISNUMBER(B${summaryRowIdx}), ISNUMBER(E${summaryRowIdx})), MAX(0, B${summaryRowIdx}-E${summaryRowIdx}), ${fallbackExpr})`,
        result: fResult,
      });
    } else {
      setCellValueSafely(wsSummary, summaryRowIdx, 6, meta.freeGateVisitors > 0 ? meta.freeGateVisitors : null);
    }
    setCellValueSafely(wsSummary, summaryRowIdx, 7, effectiveG);

    // Doanh thu máng 1 (Cột 8), máng 2 (Cột 9), máng 3 (Cột 10) & Tổng doanh thu (Cột 11)
    if (nonOperating) {
      for (const c of [8, 9, 10]) {
        const cCell = sRow.getCell(c);
        if (isClosedMarker(cCell.value) || getCellFillArgb(cCell) === 'FFFF0000') {
          applyOpenSummaryPerChuteRevenueCellStyle(cCell);
        }
        setCellValueSafely(wsSummary, summaryRowIdx, c, null);
      }
      applyClosedSloseCell(sRow.getCell(11));
    } else {
      const kCell = sRow.getCell(11);
      applyOpenSummaryRevenueCellStyle(kCell);

      const clearClosedFillIfNeeded = (cell: ExcelJS.Cell) => {
        if (isClosedMarker(cell.value) || getCellFillArgb(cell) === 'FFFF0000') {
          applyOpenSummaryPerChuteRevenueCellStyle(cell);
        }
      };

      const writeColICell = () => {
        const cell9 = sRow.getCell(9);
        const m2Raw = meta?.mang2Revenue;
        if (typeof m2Raw === 'number' && Number.isFinite(m2Raw) && m2Raw > 0) {
          clearClosedFillIfNeeded(cell9);
          setCellValueSafely(wsSummary, summaryRowIdx, 9, Math.round(m2Raw));
          setCellNumFmt(cell9, '#,##0');
        } else if (preserveHistorical && existingSummaryI > 0) {
          clearClosedFillIfNeeded(cell9);
          setCellValueSafely(wsSummary, summaryRowIdx, 9, existingSummaryI);
          setCellNumFmt(cell9, '#,##0');
        } else if (hasAtLeastOneChuteWithHours && !chuteOpen[2]) {
          applyClosedSloseCell(cell9, PER_CHUTE_CLOSED_MARKER);
        } else {
          applyOpenSummaryPerChuteRevenueCellStyle(cell9);
          setCellValueSafely(wsSummary, summaryRowIdx, 9, 0);
        }
      };

      if (hasSplitRevenue(meta)) {
        const sanitizeSplit = (v: unknown): number | undefined =>
          typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : undefined;

        const writeSplitChuteCell = (
          colIdx: 8 | 10,
          chuteOpenFlag: boolean,
          explicitVal: number | undefined,
          existingVal: number,
        ) => {
          const cell = sRow.getCell(colIdx);
          if (explicitVal === undefined && preserveHistorical && existingVal > 0) {
            clearClosedFillIfNeeded(cell);
            setCellValueSafely(wsSummary, summaryRowIdx, colIdx, existingVal);
            setCellNumFmt(cell, '#,##0');
          } else if (
            !chuteOpenFlag &&
            hasAtLeastOneChuteWithHours &&
            (explicitVal ?? 0) <= 0 &&
            !(preserveHistorical && existingVal > 0)
          ) {
            applyClosedSloseCell(cell, PER_CHUTE_CLOSED_MARKER);
          } else {
            applyOpenSummaryPerChuteRevenueCellStyle(cell);
            setCellValueSafely(wsSummary, summaryRowIdx, colIdx, explicitVal ?? 0);
          }
        };

        writeSplitChuteCell(8, chuteOpen[1], sanitizeSplit(meta?.mang1Revenue), existingSummaryH);
        writeColICell();
        writeSplitChuteCell(10, chuteOpen[3], sanitizeSplit(meta?.mang3Revenue), existingSummaryJ);

        const hNum = numCellVal(sRow.getCell(8).value);
        const iNum = numCellVal(sRow.getCell(9).value);
        const jNum = numCellVal(sRow.getCell(10).value);
        setCellValueSafely(wsSummary, summaryRowIdx, 11, {
          formula: `IF(COUNT(H${summaryRowIdx}:J${summaryRowIdx})>0, SUM(H${summaryRowIdx}:J${summaryRowIdx}), "")`,
          result: hNum + iNum + jNum,
        });
      } else {
        writeColICell();
        if (preserveHistorical && existingSummaryHasPerChute && Math.abs(existingSummaryRev - totalRevenue) < 1) {
          for (const [m, colIdx, existingM] of [
            [1, 8, existingSummaryH],
            [3, 10, existingSummaryJ],
          ] as const) {
            const cell = sRow.getCell(colIdx);
            if (!chuteOpen[m] && hasAtLeastOneChuteWithHours && existingM <= 0) {
              applyClosedSloseCell(cell, PER_CHUTE_CLOSED_MARKER);
            } else {
              const wasClosed = isClosedMarker(cell.value);
              clearClosedFillIfNeeded(cell);
              if (wasClosed) {
                setCellValueSafely(wsSummary, summaryRowIdx, colIdx, null);
              }
            }
          }
          const hNum = numCellVal(sRow.getCell(8).value);
          const iNum = numCellVal(sRow.getCell(9).value);
          const jNum = numCellVal(sRow.getCell(10).value);
          const sumKept = hNum + iNum + jNum;
          setCellValueSafely(wsSummary, summaryRowIdx, 11, {
            formula: `IF(COUNT(H${summaryRowIdx}:J${summaryRowIdx})>0, SUM(H${summaryRowIdx}:J${summaryRowIdx}), "")`,
            result: sumKept > 0 ? sumKept : existingSummaryRev,
          });
        } else {
          for (const [m, colIdx] of [
            [1, 8],
            [3, 10],
          ] as const) {
            const cell = sRow.getCell(colIdx);
            if (!chuteOpen[m] && hasAtLeastOneChuteWithHours) {
              applyClosedSloseCell(cell, PER_CHUTE_CLOSED_MARKER);
            } else {
              clearClosedFillIfNeeded(cell);
              setCellValueSafely(wsSummary, summaryRowIdx, colIdx, null);
            }
          }
          setCellValueSafely(wsSummary, summaryRowIdx, 11, totalRevenue);
        }
      }
    }

    updateSummaryTotalsRow(wsSummary, totalRowIdx);
  }

  // 3. Sheet: Thời gian vận hành
  if (wsSched) {
    let schedRowIdx = -1;
    let insertIdx = -1;
    let lastGroupEndRow = 4;
    let insideMatchedOrLastGroup = false;
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const row = wsSched.getRow(r);
      const rawA = row.getCell(1).value;
      const d = parseExcelDate(rawA);
      if (d !== null) {
        insideMatchedOrLastGroup = true;
        lastGroupEndRow = r;
        if (d === date && schedRowIdx === -1) {
          schedRowIdx = r;
        } else if (d > date && insertIdx === -1 && schedRowIdx === -1) {
          insertIdx = r;
          insideMatchedOrLastGroup = false;
        }
      } else if (rawA === null && insideMatchedOrLastGroup && isRowWithNonNullData(row, 2, 40)) {
        lastGroupEndRow = r;
      } else {
        insideMatchedOrLastGroup = false;
      }
    }
    const existedSchedRow = schedRowIdx !== -1;
    if (schedRowIdx === -1) {
      if (insertIdx !== -1) {
        wsSched.spliceRows(insertIdx, 0, []);
        shiftWorksheetAfterSplice(wsSched, insertIdx, 1, 40);
        schedRowIdx = insertIdx;
        const styleSrcRow = schedRowIdx > 5 ? schedRowIdx - 1 : schedRowIdx + 1;
        if (styleSrcRow <= wsSched.rowCount) {
          copyRowStyle(wsSched.getRow(styleSrcRow), wsSched.getRow(schedRowIdx), 40);
        }
      } else {
        schedRowIdx = lastGroupEndRow + 1;
        if (schedRowIdx > 5) {
          copyRowStyle(wsSched.getRow(schedRowIdx - 1), wsSched.getRow(schedRowIdx), 40);
        }
      }
    }

    const mangOffsets = [
      { mang: 1 as const, base: 0, line1: 'line1', line2: 'line2' },
      { mang: 2 as const, base: 13, line1: 'line3', line2: 'line4' },
      { mang: 3 as const, base: 26, line1: 'line5', line2: 'line6' },
    ];

    // Nếu dòng lịch sử đã có dòng nối tiếp (multi-row pause) và payload Firestore không có pauseLogs hoặc schedule -> bảo toàn
    const hasContinuationRow =
      existedSchedRow &&
      schedRowIdx + 1 <= wsSched.rowCount &&
      wsSched.getRow(schedRowIdx + 1).getCell(1).value === null &&
      isRowWithNonNullData(wsSched.getRow(schedRowIdx + 1), 2, 40);

    if (
      preserveHistorical &&
      existedSchedRow &&
      !nonOperating &&
      ((hasContinuationRow && !hasAnyPauseLogs(schedules)) ||
        (!hasAnyScheduleHours(schedules) && isRowWithNonNullData(wsSched.getRow(schedRowIdx), 2, 40)))
    ) {
      if (hasAtLeastOneChuteWithHours) {
        const preservedRow = wsSched.getRow(schedRowIdx);
        for (const mo of mangOffsets) {
          if (!chuteOpen[mo.mang]) {
            applyClosedSloseCell(preservedRow.getCell(mo.base + 14), PER_CHUTE_CLOSED_MARKER);
          }
        }
      }
      return;
    }

    const scRow = wsSched.getRow(schedRowIdx);
    setCellValueSafely(wsSched, schedRowIdx, 1, dateObj);
    setCellNumFmt(scRow.getCell(1), 'dd/mm/yyyy');

    for (const mo of mangOffsets) {
      const b = mo.base;
      const sch = (schedules as SchedulesWithLogs)[mo.mang];
      const openTime = sch?.openTime ? (normalizeHHMM(sch.openTime) ?? '') : '';
      const closeTime = sch?.closeTime ? (normalizeHHMM(sch.closeTime) ?? '') : '';
      const openExcelDate = hhmmToExcelDate(openTime);
      const closeExcelDate = hhmmToExcelDate(closeTime);
      setCellValueSafely(wsSched, schedRowIdx, b + 2, openExcelDate);
      setCellValueSafely(wsSched, schedRowIdx, b + 3, closeExcelDate);

      const logs = sch?.pauseLogs ?? [];
      const sumCat = (cat: string, scope?: string) =>
        logs
          .filter(
            (l) =>
              l.category === cat &&
              (scope === undefined ? true : scope === 'both' ? !l.lineScope || l.lineScope === 'both' : l.lineScope === scope),
          )
          .reduce((acc, l) => acc + (Number(l.durationMinutes) || 0), 0);

      const techBoth = sumCat('technical', 'both');
      const maintBoth = sumCat('maintenance', 'both');
      const custMin = sumCat('customer', undefined);
      const lightMin = sumCat('lightning', undefined);
      const fogMin = sumCat('fog', undefined);
      const rainMin = sumCat('rain', undefined);

      setCellValueSafely(wsSched, schedRowIdx, b + 4, minToExcelDate(sumCat('technical', mo.line1)));
      setCellValueSafely(wsSched, schedRowIdx, b + 5, minToExcelDate(sumCat('technical', mo.line2)));
      setCellValueSafely(wsSched, schedRowIdx, b + 6, minToExcelDate(techBoth));
      setCellValueSafely(wsSched, schedRowIdx, b + 7, minToExcelDate(sumCat('maintenance', mo.line1)));
      setCellValueSafely(wsSched, schedRowIdx, b + 8, minToExcelDate(sumCat('maintenance', mo.line2)));
      setCellValueSafely(wsSched, schedRowIdx, b + 9, minToExcelDate(maintBoth));
      setCellValueSafely(wsSched, schedRowIdx, b + 10, minToExcelDate(custMin));
      setCellValueSafely(wsSched, schedRowIdx, b + 11, minToExcelDate(lightMin));
      setCellValueSafely(wsSched, schedRowIdx, b + 12, minToExcelDate(fogMin));
      setCellValueSafely(wsSched, schedRowIdx, b + 13, minToExcelDate(rainMin));

      const runCell = scRow.getCell(b + 14);
      if (nonOperating) {
        applyClosedSloseCell(runCell);
      } else if (hasAtLeastOneChuteWithHours && !chuteOpen[mo.mang]) {
        applyClosedSloseCell(runCell, PER_CHUTE_CLOSED_MARKER);
      } else {
        const cOpen = COL_LETTERS[b + 2]!;
        const cClose = COL_LETTERS[b + 3]!;
        const cTechBoth = COL_LETTERS[b + 6]!;
        const cMaintBoth = COL_LETTERS[b + 9]!;
        const cCust = COL_LETTERS[b + 10]!;
        const cLight = COL_LETTERS[b + 11]!;
        const cFog = COL_LETTERS[b + 12]!;
        const cRain = COL_LETTERS[b + 13]!;
        const r = schedRowIdx;

        const actualPaused = sch
          ? sch.pauseLogs !== undefined
            ? sumPauseRecordsMinutes(sch.pauseLogs, mo.mang)
            : Math.max(0, Math.round(Number(sch.pausedMinutes) || 0))
          : 0;
        const rawFormulaPaused = techBoth + maintBoth + custMin + lightMin + fogMin + rainMin;
        const netRunMin =
          sch &&
          openExcelDate !== null &&
          closeExcelDate !== null &&
          closeExcelDate.getTime() > openExcelDate.getTime()
            ? runMinutes(openTime, closeTime, actualPaused)
            : null;
        const netRunResult =
          netRunMin !== null
            ? (minToExcelDate(netRunMin) ?? new Date(Date.UTC(1899, 11, 30, 0, 0, 0)))
            : '';

        const formula =
          sch?.pauseLogs === undefined || rawFormulaPaused !== actualPaused
            ? `IF(AND(ISNUMBER(${cOpen}${r}), ISNUMBER(${cClose}${r}), ${cClose}${r}>${cOpen}${r}), MAX(0, ${cClose}${r}-${cOpen}${r}-${actualPaused}/1440), "")`
            : `IF(AND(ISNUMBER(${cOpen}${r}), ISNUMBER(${cClose}${r}), ${cClose}${r}>${cOpen}${r}), MAX(0, ${cClose}${r}-${cOpen}${r}-(${cTechBoth}${r}+${cMaintBoth}${r}+${cCust}${r}+${cLight}${r}+${cFog}${r}+${cRain}${r})), "")`;

        setCellValueSafely(wsSched, schedRowIdx, b + 14, {
          formula,
          result: netRunResult,
        });
        applyOpenRunCellStyle(runCell);
      }
    }
  }
}

interface MatrixBlockSnapshot {
  date: string;
  rows: Array<{
    height: number | undefined;
    cells: Array<{ value: ExcelJS.CellValue; style: Partial<ExcelJS.Style> }>;
  }>;
}

function captureMatrixBlock(wsMatrix: ExcelJS.Worksheet, startRow: number, date: string): MatrixBlockSnapshot {
  const rows: MatrixBlockSnapshot['rows'] = [];
  for (let i = 0; i < 11; i++) {
    const row = wsMatrix.getRow(startRow + i);
    const cells: MatrixBlockSnapshot['rows'][number]['cells'] = [];
    for (let c = 1; c <= 20; c++) {
      const cell = row.getCell(c);
      cells.push({
        value: cell.value,
        style: cell.style,
      });
    }
    rows.push({ height: row.height, cells });
  }
  return { date, rows };
}

function writeMatrixBlockSnapshot(
  wsMatrix: ExcelJS.Worksheet,
  startRow: number,
  block: MatrixBlockSnapshot,
): void {
  const dateObj = new Date(`${block.date}T00:00:00.000Z`);
  for (let i = 0; i < 11; i++) {
    const r = startRow + i;
    const dstRow = wsMatrix.getRow(r);
    const src = block.rows[i]!;
    if (src.height !== undefined) dstRow.height = src.height;
    for (let c = 1; c <= 20; c++) {
      const dstCell = dstRow.getCell(c);
      const cellSnap = src.cells[c - 1]!;
      dstCell.style = cellSnap.style;
      dstCell.value = cellSnap.value;
    }
    dstRow.getCell(1).value = dateObj;
    setCellNumFmt(dstRow.getCell(1), 'dd/mm/yyyy');

    if (i < 10) {
      for (const lc of MATRIX_LINE_COLS) {
        const sCol = COL_LETTERS[lc.s]!;
        const dCol = COL_LETTERS[lc.d]!;
        const pCell = dstRow.getCell(lc.p);
        const existingRes = pCell.value && typeof pCell.value === 'object' && 'result' in pCell.value ? pCell.value.result : '';
        pCell.value = {
          formula: `IF(COUNT(${sCol}${r}:${dCol}${r})>0, ${sCol}${r}+${dCol}${r}*2, "")`,
          result: existingRes !== undefined ? existingRes : '',
        } as ExcelJS.CellFormulaValue;
      }
    } else {
      dstRow.getCell(2).value = 'Tổng';
      for (let c = 3; c <= 20; c++) {
        const dstCell = dstRow.getCell(c);
        if (isClosedMarker(dstCell.value)) continue;
        const colLet = COL_LETTERS[c]!;
        const existingRes =
          dstCell.value && typeof dstCell.value === 'object' && 'result' in dstCell.value
            ? dstCell.value.result
            : typeof dstCell.value === 'number'
              ? dstCell.value
              : '';
        dstCell.value = {
          formula: `IF(COUNT(${colLet}${startRow}:${colLet}${r - 1})>0, SUM(${colLet}${startRow}:${colLet}${r - 1}), "")`,
          result: existingRes !== undefined ? existingRes : '',
        } as ExcelJS.CellFormulaValue;
      }
    }
  }
  wsMatrix.mergeCells(`A${startRow}:A${startRow + 10}`);
}

function isScheduleRowOperating(row: ExcelJS.Row): boolean {
  for (const col of [14, 27, 40]) {
    const v = row.getCell(col).value;
    if (isClosedMarker(v)) continue;
    if (v instanceof Date) return true;
    if (v && typeof v === 'object' && 'result' in v && (v as { result: unknown }).result instanceof Date) {
      return true;
    }
  }
  return false;
}

function isMatrixBlockOperating(wsMatrix: ExcelJS.Worksheet, startRow: number): boolean {
  for (let r = startRow; r < startRow + 10; r++) {
    const row = wsMatrix.getRow(r);
    for (const c of MATRIX_INPUT_COLS) {
      if (numCellVal(row.getCell(c).value) > 0) return true;
    }
  }
  const sumRow = wsMatrix.getRow(startRow + 10);
  for (const c of MATRIX_PASSENGER_COLS) {
    if (numCellVal(sumRow.getCell(c).value) > 0) return true;
  }
  return false;
}

function getMatrixBlockPassengers(wsMatrix: ExcelJS.Worksheet, startRow: number): number {
  const sumRow = wsMatrix.getRow(startRow + 10);
  let sumRowTotal = 0;
  for (const c of MATRIX_PASSENGER_COLS) {
    sumRowTotal += numCellVal(sumRow.getCell(c).value);
  }
  if (sumRowTotal > 0) return sumRowTotal;

  let slotTotal = 0;
  for (let r = startRow; r < startRow + 10; r++) {
    const row = wsMatrix.getRow(r);
    for (const lc of MATRIX_LINE_COLS) {
      const pVal = numCellVal(row.getCell(lc.p).value);
      if (pVal > 0) {
        slotTotal += pVal;
      } else {
        slotTotal += numCellVal(row.getCell(lc.s).value) + numCellVal(row.getCell(lc.d).value) * 2;
      }
    }
  }
  return slotTotal;
}

function insertScheduleRowForDate(wsSched: ExcelJS.Worksheet, date: string, isOperating: boolean): void {
  let insertIdx = -1;
  let lastGroupEndRow = 4;
  let insideGroup = false;
  for (let r = 5; r <= wsSched.rowCount; r++) {
    const row = wsSched.getRow(r);
    const rawA = row.getCell(1).value;
    const d = parseExcelDate(rawA);
    if (d !== null) {
      if (d === date) return;
      if (d > date && insertIdx === -1) {
        insertIdx = r;
        break;
      }
      insideGroup = true;
      lastGroupEndRow = r;
    } else if (rawA === null && insideGroup && isRowWithNonNullData(row, 2, 40)) {
      lastGroupEndRow = r;
    } else {
      insideGroup = false;
    }
  }

  let schedRowIdx: number;
  if (insertIdx !== -1) {
    wsSched.spliceRows(insertIdx, 0, []);
    shiftWorksheetAfterSplice(wsSched, insertIdx, 1, 40);
    schedRowIdx = insertIdx;
    const styleSrcRow = schedRowIdx > 5 ? schedRowIdx - 1 : schedRowIdx + 1;
    if (styleSrcRow <= wsSched.rowCount) {
      copyRowStyle(wsSched.getRow(styleSrcRow), wsSched.getRow(schedRowIdx), 40);
    }
  } else {
    schedRowIdx = lastGroupEndRow + 1;
    if (schedRowIdx > 5) {
      copyRowStyle(wsSched.getRow(schedRowIdx - 1), wsSched.getRow(schedRowIdx), 40);
    }
  }

  const scRow = wsSched.getRow(schedRowIdx);
  setCellValueSafely(wsSched, schedRowIdx, 1, new Date(`${date}T00:00:00.000Z`));
  setCellNumFmt(scRow.getCell(1), 'dd/mm/yyyy');
  for (let c = 2; c <= 40; c++) {
    setCellValueSafely(wsSched, schedRowIdx, c, null);
  }

  for (const base of [0, 13, 26]) {
    const runCell = scRow.getCell(base + 14);
    if (isOperating) {
      const cOpen = COL_LETTERS[base + 2]!;
      const cClose = COL_LETTERS[base + 3]!;
      const cTechBoth = COL_LETTERS[base + 6]!;
      const cMaintBoth = COL_LETTERS[base + 9]!;
      const cCust = COL_LETTERS[base + 10]!;
      const cLight = COL_LETTERS[base + 11]!;
      const cFog = COL_LETTERS[base + 12]!;
      const cRain = COL_LETTERS[base + 13]!;
      const r = schedRowIdx;
      setCellValueSafely(wsSched, schedRowIdx, base + 14, {
        formula: `IF(AND(ISNUMBER(${cOpen}${r}), ISNUMBER(${cClose}${r}), ${cClose}${r}>${cOpen}${r}), MAX(0, ${cClose}${r}-${cOpen}${r}-(${cTechBoth}${r}+${cMaintBoth}${r}+${cCust}${r}+${cLight}${r}+${cFog}${r}+${cRain}${r})), "")`,
        result: '',
      });
      applyOpenRunCellStyle(runCell);
    } else {
      applyClosedSloseCell(runCell);
    }
  }
}

function insertSummaryRowForDate(
  wsSummary: ExcelJS.Worksheet,
  date: string,
  isOperating: boolean,
  matrixPassengers = 0,
): void {
  let totalRowIdx = Math.max(3, wsSummary.rowCount);
  let insertIdx = -1;
  for (let r = 3; r <= wsSummary.rowCount; r++) {
    const v1 = wsSummary.getRow(r).getCell(1).value;
    if (String(v1 ?? '').trim() === 'Tổng cộng') {
      totalRowIdx = r;
      break;
    }
    const d = parseExcelDate(v1);
    if (d === date) return;
    if (d !== null && d > date && insertIdx === -1) {
      insertIdx = r;
    }
  }

  const targetIdx = insertIdx !== -1 ? insertIdx : totalRowIdx;
  wsSummary.spliceRows(targetIdx, 0, []);
  shiftWorksheetAfterSplice(wsSummary, targetIdx, 1, 11);
  const summaryRowIdx = targetIdx;
  totalRowIdx++;

  const styleSrcRow = summaryRowIdx > 3 ? summaryRowIdx - 1 : summaryRowIdx + 1;
  if (styleSrcRow < totalRowIdx) {
    copyRowStyle(wsSummary.getRow(styleSrcRow), wsSummary.getRow(summaryRowIdx), 11);
  }

  const sRow = wsSummary.getRow(summaryRowIdx);
  setCellValueSafely(wsSummary, summaryRowIdx, 1, new Date(`${date}T00:00:00.000Z`));
  setCellNumFmt(sRow.getCell(1), 'dd/mm/yyyy');
  setCellValueSafely(wsSummary, summaryRowIdx, 2, isOperating ? matrixPassengers : 0);
  setCellValueSafely(wsSummary, summaryRowIdx, 3, null);
  setCellValueSafely(wsSummary, summaryRowIdx, 4, {
    formula: `IF(AND(ISNUMBER(B${summaryRowIdx}), ISNUMBER(C${summaryRowIdx}), C${summaryRowIdx}>0), B${summaryRowIdx}/C${summaryRowIdx}, "")`,
    result: '',
  });
  setCellValueSafely(wsSummary, summaryRowIdx, 5, null);
  if (date >= '2026-02-12') {
    setCellValueSafely(wsSummary, summaryRowIdx, 6, {
      formula: `IF(AND(ISNUMBER(B${summaryRowIdx}), ISNUMBER(E${summaryRowIdx})), MAX(0, B${summaryRowIdx}-E${summaryRowIdx}), "")`,
      result: '',
    });
  } else {
    setCellValueSafely(wsSummary, summaryRowIdx, 6, null);
  }
  setCellValueSafely(wsSummary, summaryRowIdx, 7, null);
  setCellValueSafely(wsSummary, summaryRowIdx, 8, null);
  setCellValueSafely(wsSummary, summaryRowIdx, 9, null);
  setCellValueSafely(wsSummary, summaryRowIdx, 10, null);

  const kCell = sRow.getCell(11);
  if (isOperating) {
    applyOpenSummaryRevenueCellStyle(kCell);
    setCellValueSafely(wsSummary, summaryRowIdx, 11, {
      formula: `IF(COUNT(H${summaryRowIdx}:J${summaryRowIdx})>0, SUM(H${summaryRowIdx}:J${summaryRowIdx}), "")`,
      result: '',
    });
  } else {
    applyClosedSloseCell(kCell);
  }
  updateSummaryTotalsRow(wsSummary, totalRowIdx);
}

/**
 * Đối chiếu toàn bộ các ngày trên cả 3 sheet ("Thời gian vận hành", "Báo Cáo Tổng Hợp", "MA TRẬN GIỜ"):
 * - Khi fillMissingDates=true: tự động chèn các ngày lịch còn thiếu theo thứ tự thời gian.
 * - Bảo đảm parity ngày giữa cả 3 sheet cho cả ngày vận hành lẫn ngày không vận hành (không ghi đè dữ liệu lịch sử).
 * - Mọi ngày không vận hành (không có doanh thu tại quầy hoặc không có dữ liệu vận hành) được đánh dấu
 *   'SLOSE' nền đỏ (FFFF0000) trên cả 3 sheet mà vẫn giữ nguyên cấu trúc & công thức SUM/COUNT không lỗi.
 */
export function reconcileClosedDaysWithoutCounterRevenue(
  wb: ExcelJS.Workbook,
  options?: ReconcileNonOperatingOptions,
): number {
  const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp');
  const wsSched = wb.getWorksheet('Thời gian vận hành');
  const wsMatrix = wb.getWorksheet('MA TRẬN GIỜ');

  const collectDates = () => {
    const allDates = new Set<string>();
    const revenueByDate = new Map<string, boolean>();
    const summarySet = new Set<string>();
    const schedSet = new Set<string>();
    const matrixSet = new Set<string>();
    const matrixPassengersByDate = new Map<string, number>();

    if (wsSummary) {
      for (let r = 3; r <= wsSummary.rowCount; r++) {
        const row = wsSummary.getRow(r);
        const v1 = row.getCell(1).value;
        if (String(v1 ?? '').trim() === 'Tổng cộng') break;
        const d = parseExcelDate(v1);
        if (!d) continue;
        allDates.add(d);
        summarySet.add(d);
        const hasRev = [8, 9, 10, 11].some((c) => numCellVal(row.getCell(c).value) > 0);
        revenueByDate.set(d, hasRev);
      }
    }
    if (wsSched) {
      for (let r = 5; r <= wsSched.rowCount; r++) {
        const row = wsSched.getRow(r);
        const d = parseExcelDate(row.getCell(1).value);
        if (!d) continue;
        allDates.add(d);
        schedSet.add(d);
        if (!revenueByDate.has(d) && isScheduleRowOperating(row)) {
          revenueByDate.set(d, true);
        }
      }
    }
    if (wsMatrix) {
      for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
        const d = parseExcelDate(wsMatrix.getRow(r).getCell(1).value);
        if (!d) continue;
        allDates.add(d);
        matrixSet.add(d);
        matrixPassengersByDate.set(d, getMatrixBlockPassengers(wsMatrix, r));
        if (!revenueByDate.has(d) && isMatrixBlockOperating(wsMatrix, r)) {
          revenueByDate.set(d, true);
        }
      }
    }
    return { allDates, revenueByDate, summarySet, schedSet, matrixSet, matrixPassengersByDate };
  };

  let { allDates, revenueByDate, summarySet, schedSet, matrixSet, matrixPassengersByDate } = collectDates();
  let insertedCount = 0;

  // Chèn các ngày lịch bị thiếu (nếu bật fillMissingDates)
  if (options?.fillMissingDates) {
    const sortedExisting = Array.from(allDates).sort();
    const minDate =
      options.fromDate && isValidIsoDateKey(options.fromDate)
        ? options.fromDate
        : sortedExisting[0];
    const maxDate =
      options.toDate && isValidIsoDateKey(options.toDate)
        ? options.toDate
        : sortedExisting[sortedExisting.length - 1];

    if (minDate && maxDate && minDate <= maxDate) {
      for (const d of eachDateKeyInRange(minDate, maxDate)) {
        if (!summarySet.has(d) && !schedSet.has(d) && !matrixSet.has(d)) {
          upsertDayIntoExcelWorkbook(wb, createEmptyClosedPayload(d), { preserveHistorical: true });
          insertedCount++;
        }
      }
      ({ allDates, revenueByDate, summarySet, schedSet, matrixSet, matrixPassengersByDate } = collectDates());
    }
  }

  // Bảo đảm parity giữa Báo Cáo Tổng Hợp & Thời gian vận hành cho cả ngày vận hành lẫn ngày nghỉ
  const insertedOperatingSummaryDates = new Set<string>();
  for (const d of Array.from(allDates).sort()) {
    const isOp = Boolean(revenueByDate.get(d));
    if (wsSummary && !summarySet.has(d)) {
      insertSummaryRowForDate(wsSummary, d, isOp, matrixPassengersByDate.get(d) ?? 0);
      if (isOp) {
        insertedOperatingSummaryDates.add(d);
      }
      insertedCount++;
    }
    if (wsSched && !schedSet.has(d)) {
      insertScheduleRowForDate(wsSched, d, isOp);
      insertedCount++;
    }
  }
  ({ allDates, revenueByDate } = collectDates());
  for (const d of insertedOperatingSummaryDates) {
    revenueByDate.set(d, true);
  }

  // Thu thập trạng thái hoạt động từng máng từ sheet Thời gian vận hành cho các ngày vận hành có máng đóng riêng lẻ
  const partialChuteOpenByDate = new Map<string, Record<1 | 2 | 3, boolean>>();
  if (wsSched) {
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const row = wsSched.getRow(r);
      const d = parseExcelDate(row.getCell(1).value);
      if (!d || !revenueByDate.get(d)) continue;
      const m1 = isExcelChuteOpenOnSchedRow(row, 0);
      const m2 = isExcelChuteOpenOnSchedRow(row, 13);
      const m3 = isExcelChuteOpenOnSchedRow(row, 26);
      if ((m1 || m2 || m3) && !(m1 && m2 && m3)) {
        partialChuteOpenByDate.set(d, { 1: m1, 2: m2, 3: m3 });
      }
    }
  }

  // 1. Thời gian vận hành: đánh dấu 'SLOSE' (FFFF0000) ở cols 14, 27, 40 cho mọi ngày không vận hành,
  // hoặc đánh dấu 'CLOSE' (FFFF0000) theo từng máng đóng riêng lẻ trong ngày vận hành
  if (wsSched) {
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const row = wsSched.getRow(r);
      const d = parseExcelDate(row.getCell(1).value);
      if (!d) continue;
      if (!revenueByDate.get(d)) {
        applyClosedSloseCell(row.getCell(14));
        applyClosedSloseCell(row.getCell(27));
        applyClosedSloseCell(row.getCell(40));
      } else {
        const co = partialChuteOpenByDate.get(d);
        if (co) {
          for (const [m, col] of [
            [1, 14],
            [2, 27],
            [3, 40],
          ] as const) {
            if (!co[m]) {
              applyClosedSloseCell(row.getCell(col), PER_CHUTE_CLOSED_MARKER);
            }
          }
        }
      }
    }
  }

  // 2. Báo Cáo Tổng Hợp: giữ nguyên cột C (Khách lên cáp), xóa H..J, đánh dấu cột 11 (K) = 'SLOSE' (FFFF0000) cho ngày nghỉ,
  // hoặc đánh dấu 'CLOSE' (FFFF0000) vào cột doanh thu H/I/J của từng máng đóng riêng lẻ, rồi cập nhật Tổng cộng
  if (wsSummary) {
    let totalRowIdx = -1;
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const row = wsSummary.getRow(r);
      const v1 = row.getCell(1).value;
      if (String(v1 ?? '').trim() === 'Tổng cộng') {
        totalRowIdx = r;
        break;
      }
      const d = parseExcelDate(v1);
      if (!d) continue;
      if (!revenueByDate.get(d)) {
        for (const c of [8, 9, 10]) {
          const cCell = row.getCell(c);
          if (isClosedMarker(cCell.value) || getCellFillArgb(cCell) === 'FFFF0000') {
            applyOpenSummaryPerChuteRevenueCellStyle(cCell);
          }
          setCellValueSafely(wsSummary, r, c, null);
        }
        applyClosedSloseCell(row.getCell(11));
      } else {
        const co = partialChuteOpenByDate.get(d);
        if (co) {
          for (const m of [1, 2, 3] as const) {
            if (!co[m]) {
              const cell = row.getCell(7 + m);
              if (numCellVal(cell.value) <= 0) {
                applyClosedSloseCell(cell, PER_CHUTE_CLOSED_MARKER);
              }
            }
          }
        }
        if (!co || co[2]) {
          const cell9 = row.getCell(9);
          const v9 = cell9.value;
          if (
            numCellVal(v9) <= 0 &&
            (v9 === null || v9 === undefined || v9 === '' || isClosedMarker(v9))
          ) {
            applyOpenSummaryPerChuteRevenueCellStyle(cell9);
            setCellValueSafely(wsSummary, r, 9, 0);
          }
        }
        const kCell = row.getCell(11);
        const kFormula = typeof kCell.formula === 'string' ? kCell.formula : '';
        if (kFormula.length > 0) {
          const hasNumericPerChute = [8, 9, 10].some((c) => {
            const v = row.getCell(c).value;
            return typeof v === 'number' && Number.isFinite(v);
          });
          if (hasNumericPerChute) {
            const sumOpen =
              numCellVal(row.getCell(8).value) +
              numCellVal(row.getCell(9).value) +
              numCellVal(row.getCell(10).value);
            if (kCell.result !== sumOpen) {
              setCellValueSafely(wsSummary, r, 11, {
                formula: kFormula,
                result: sumOpen,
              });
            }
          }
        }
      }
    }
    if (totalRowIdx !== -1) {
      updateSummaryTotalsRow(wsSummary, totalRowIdx);
    }
  }

  // 3. MA TRẬN GIỜ: bảo đảm có đủ block 11 dòng cho mọi ngày (cả ngày vận hành lẫn ngày không vận hành),
  // merge A{start}:A{start+10}, giữ ô nhập liệu C,D,F,G,I,J,L,M,O,P,R,S = null và đánh dấu dòng Tổng các cột khách = 'SLOSE' (FFFF0000) với ngày nghỉ,
  // hoặc đánh dấu 'CLOSE' (FFFF0000) ở các cột khách dòng Tổng cho máng đóng riêng lẻ
  if (wsMatrix) {
    const existingMatrixDates = new Set<string>();
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      const d = parseExcelDate(wsMatrix.getRow(r).getCell(1).value);
      if (d) existingMatrixDates.add(d);
    }

    const missingMatrixDates = Array.from(allDates)
      .filter((d) => !existingMatrixDates.has(d))
      .sort();

    if (missingMatrixDates.length > 0) {
      // Tách sharedFormula và dựng lại một lượt O(N) để chèn hàng loạt block còn thiếu cực nhanh và an toàn
      detachAllSharedFormulas(wsMatrix);
      const blocks: MatrixBlockSnapshot[] = [];
      let sampleBlock: MatrixBlockSnapshot | null = null;
      let sampleOpenBlock: MatrixBlockSnapshot | null = null;
      for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
        const d = parseExcelDate(wsMatrix.getRow(r).getCell(1).value);
        if (!d) continue;
        const snap = captureMatrixBlock(wsMatrix, r, d);
        if (!sampleBlock) sampleBlock = snap;
        if (!sampleOpenBlock && revenueByDate.get(d)) sampleOpenBlock = snap;
        blocks.push(snap);
      }
      const styleTemplateBlock = sampleOpenBlock ?? sampleBlock;

      const merges = [...(wsMatrix.model.merges ?? [])];
      for (const m of merges) {
        const b = parseRangeBounds(m);
        if (b && b.r1 >= 4) {
          wsMatrix.unMergeCells(m);
        }
      }
      truncateWorksheetFromRow(wsMatrix, 4);

      const blocksByDate = new Map(blocks.map((b) => [b.date, b]));
      for (const d of missingMatrixDates) {
        if (!blocksByDate.has(d)) {
          const placeholder: MatrixBlockSnapshot = {
            date: d,
            rows: styleTemplateBlock
              ? styleTemplateBlock.rows.map((r, idx) => ({
                  height: r.height,
                  cells: r.cells.map((c, colIdx) => ({
                    value: colIdx === 1 ? (idx < SLOTS_EXCEL.length ? SLOTS_EXCEL[idx]!.label : 'Tổng') : null,
                    style: JSON.parse(JSON.stringify(c.style)) as Partial<ExcelJS.Style>,
                  })),
                }))
              : Array.from({ length: 11 }, (_, idx) => ({
                  height: undefined,
                  cells: Array.from({ length: 20 }, (_unused, colIdx) => ({
                    value: colIdx === 1 ? (idx < SLOTS_EXCEL.length ? SLOTS_EXCEL[idx]!.label : 'Tổng') : null,
                    style: {},
                  })),
                })),
          };
          blocksByDate.set(d, placeholder);
        }
      }

      const sortedBlocks = Array.from(blocksByDate.values()).sort((a, b) => a.date.localeCompare(b.date));
      for (let idx = 0; idx < sortedBlocks.length; idx++) {
        const startRow = 4 + idx * 11;
        const blk = sortedBlocks[idx]!;
        if (revenueByDate.get(blk.date)) {
          writeMatrixBlockSnapshot(wsMatrix, startRow, blk);
          const sumRow = wsMatrix.getRow(startRow + 10);
          if (!existingMatrixDates.has(blk.date)) {
            for (const c of MATRIX_PASSENGER_COLS) {
              applyOpenMatrixSumCellStyle(sumRow.getCell(c));
            }
          }
          const co = partialChuteOpenByDate.get(blk.date);
          if (co) {
            for (const m of [1, 2, 3] as const) {
              if (!co[m]) {
                for (const c of CHUTE_MATRIX_PASSENGER_COLS[m]) {
                  applyClosedSloseCell(sumRow.getCell(c), PER_CHUTE_CLOSED_MARKER);
                }
              }
            }
          }
        } else {
          // Áp dụng style mẫu trước rồi ghi block đóng cửa SLOSE
          for (let i = 0; i < 11; i++) {
            const dstRow = wsMatrix.getRow(startRow + i);
            const srcRow = blk.rows[i]!;
            if (srcRow.height !== undefined) dstRow.height = srcRow.height;
            for (let c = 1; c <= 20; c++) {
              dstRow.getCell(c).style = srcRow.cells[c - 1]!.style;
            }
          }
          writeClosedMatrixBlock(wsMatrix, startRow, blk.date, true);
        }
      }
      insertedCount += missingMatrixDates.length;
    } else {
      for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
        const d = parseExcelDate(wsMatrix.getRow(r).getCell(1).value);
        if (!d) continue;
        if (!revenueByDate.get(d)) {
          writeClosedMatrixBlock(wsMatrix, r, d);
        } else {
          const co = partialChuteOpenByDate.get(d);
          if (co) {
            const sumRow = wsMatrix.getRow(r + 10);
            for (const m of [1, 2, 3] as const) {
              if (!co[m]) {
                for (const c of CHUTE_MATRIX_PASSENGER_COLS[m]) {
                  applyClosedSloseCell(sumRow.getCell(c), PER_CHUTE_CLOSED_MARKER);
                }
              }
            }
          }
          ensureMergeRange(wsMatrix, `A${r}:A${r + 10}`);
        }
      }
    }
  }

  return insertedCount;
}

/**
 * Lọc toàn bộ 3 sheet trong workbook theo khung ngày [fromDate, toDate]:
 * - Tách toàn bộ sharedFormula trước khi nén/xóa dòng để tránh hỏng tham chiếu.
 * - Sắp xếp tăng dần theo ngày, loại bỏ các ngày ngoài [fromDate, toDate] và ghost rows.
 * - Cập nhật lại công thức từng dòng, merges và tính lại dòng 'Tổng cộng' trên 'Báo Cáo Tổng Hợp'.
 */
export function filterWorkbookByDateRange(
  wb: ExcelJS.Workbook,
  fromDate: string,
  toDate: string,
): void {
  // 1. MA TRẬN GIỜ
  const wsMatrix = wb.getWorksheet('MA TRẬN GIỜ');
  if (wsMatrix) {
    detachAllSharedFormulas(wsMatrix);
    const keptBlocks: MatrixBlockSnapshot[] = [];
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      const d = parseExcelDate(wsMatrix.getRow(r).getCell(1).value);
      if (!d) continue;
      if (d >= fromDate && d <= toDate) {
        keptBlocks.push(captureMatrixBlock(wsMatrix, r, d));
      }
    }
    keptBlocks.sort((a, b) => a.date.localeCompare(b.date));

    const merges = [...(wsMatrix.model.merges ?? [])];
    for (const m of merges) {
      const b = parseRangeBounds(m);
      if (b && b.r1 >= 4) {
        wsMatrix.unMergeCells(m);
      }
    }
    truncateWorksheetFromRow(wsMatrix, 4);

    for (let idx = 0; idx < keptBlocks.length; idx++) {
      writeMatrixBlockSnapshot(wsMatrix, 4 + idx * 11, keptBlocks[idx]!);
    }
  }

  // 2. Báo Cáo Tổng Hợp
  const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp');
  if (wsSummary) {
    detachAllSharedFormulas(wsSummary);
    interface SummaryRowSnap {
      date: string;
      origRow: number;
      height: number | undefined;
      cells: Array<{ value: ExcelJS.CellValue; style: Partial<ExcelJS.Style> }>;
    }
    const keptRows: SummaryRowSnap[] = [];
    let totalRowSnap: Omit<SummaryRowSnap, 'date'> | null = null;

    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const row = wsSummary.getRow(r);
      const v1 = row.getCell(1).value;
      if (String(v1 ?? '').trim() === 'Tổng cộng') {
        totalRowSnap = {
          origRow: r,
          height: row.height,
          cells: Array.from({ length: 11 }, (_, i) => {
            const c = row.getCell(i + 1);
            return { value: cloneRawValue(c.value), style: cloneCellStyle(c) };
          }),
        };
        break;
      }
      const d = parseExcelDate(v1);
      if (!d) continue;
      if (d >= fromDate && d <= toDate) {
        keptRows.push({
          date: d,
          origRow: r,
          height: row.height,
          cells: Array.from({ length: 11 }, (_, i) => {
            const c = row.getCell(i + 1);
            return { value: cloneRawValue(c.value), style: cloneCellStyle(c) };
          }),
        });
      }
    }
    keptRows.sort((a, b) => a.date.localeCompare(b.date));

    const merges = [...(wsSummary.model.merges ?? [])];
    for (const m of merges) {
      const b = parseRangeBounds(m);
      if (b && b.r1 >= 3) {
        wsSummary.unMergeCells(m);
      }
    }
    truncateWorksheetFromRow(wsSummary, 3);

    for (let idx = 0; idx < keptRows.length; idx++) {
      const newRowNum = 3 + idx;
      const snap = keptRows[idx]!;
      const dstRow = wsSummary.getRow(newRowNum);
      if (snap.height !== undefined) dstRow.height = snap.height;
      for (let c = 1; c <= 11; c++) {
        const cellSnap = snap.cells[c - 1]!;
        const dstCell = dstRow.getCell(c);
        dstCell.style = cellSnap.style;
        const raw = cellSnap.value;
        if (raw && typeof raw === 'object' && 'formula' in raw && typeof raw.formula === 'string') {
          dstCell.value = {
            ...raw,
            formula: shiftFormulaRowRange(raw.formula, snap.origRow, snap.origRow, newRowNum - snap.origRow),
          } as ExcelJS.CellFormulaValue;
        } else {
          dstCell.value = raw;
        }
      }
      dstRow.getCell(1).value = new Date(`${snap.date}T00:00:00.000Z`);
      setCellNumFmt(dstRow.getCell(1), 'dd/mm/yyyy');
    }

    const totalRowIdx = 3 + keptRows.length;
    const totRow = wsSummary.getRow(totalRowIdx);
    if (totalRowSnap) {
      if (totalRowSnap.height !== undefined) totRow.height = totalRowSnap.height;
      for (let c = 1; c <= 11; c++) {
        totRow.getCell(c).style = JSON.parse(JSON.stringify(totalRowSnap.cells[c - 1]!.style)) as Partial<ExcelJS.Style>;
      }
    }
    updateSummaryTotalsRow(wsSummary, totalRowIdx);
  }

  // 3. Thời gian vận hành
  const wsSched = wb.getWorksheet('Thời gian vận hành');
  if (wsSched) {
    detachAllSharedFormulas(wsSched);
    interface SchedGroupSnap {
      date: string;
      origStart: number;
      rows: Array<{
        height: number | undefined;
        cells: Array<{ value: ExcelJS.CellValue; style: Partial<ExcelJS.Style> }>;
      }>;
    }
    const groups: SchedGroupSnap[] = [];
    let currentGroup: SchedGroupSnap | null = null;

    for (let r = 5; r <= wsSched.rowCount; r++) {
      const row = wsSched.getRow(r);
      const rawA = row.getCell(1).value;
      const d = parseExcelDate(rawA);
      if (d !== null) {
        currentGroup = {
          date: d,
          origStart: r,
          rows: [
            {
              height: row.height,
              cells: Array.from({ length: 40 }, (_, i) => {
                const c = row.getCell(i + 1);
                return { value: cloneRawValue(c.value), style: cloneCellStyle(c) };
              }),
            },
          ],
        };
        groups.push(currentGroup);
      } else if (rawA === null && currentGroup && isRowWithNonNullData(row, 2, 40)) {
        currentGroup.rows.push({
          height: row.height,
          cells: Array.from({ length: 40 }, (_, i) => {
            const c = row.getCell(i + 1);
            return { value: cloneRawValue(c.value), style: cloneCellStyle(c) };
          }),
        });
      } else {
        currentGroup = null;
      }
    }

    const keptGroups = groups
      .filter((g) => g.date >= fromDate && g.date <= toDate)
      .sort((a, b) => a.date.localeCompare(b.date));

    const merges = [...(wsSched.model.merges ?? [])];
    for (const m of merges) {
      const b = parseRangeBounds(m);
      if (b && b.r1 >= 5) {
        wsSched.unMergeCells(m);
      }
    }
    truncateWorksheetFromRow(wsSched, 5);

    let nextRow = 5;
    for (const g of keptGroups) {
      const origEnd = g.origStart + g.rows.length - 1;
      const delta = nextRow - g.origStart;
      for (let i = 0; i < g.rows.length; i++) {
        const r = nextRow + i;
        const dstRow = wsSched.getRow(r);
        const src = g.rows[i]!;
        if (src.height !== undefined) dstRow.height = src.height;
        for (let c = 1; c <= 40; c++) {
          const cellSnap = src.cells[c - 1]!;
          const dstCell = dstRow.getCell(c);
          dstCell.style = cellSnap.style;
          const raw = cellSnap.value;
          if (raw && typeof raw === 'object' && 'formula' in raw && typeof raw.formula === 'string') {
            dstCell.value = {
              ...raw,
              formula: shiftFormulaRowRange(raw.formula, g.origStart, origEnd, delta),
            } as ExcelJS.CellFormulaValue;
          } else {
            dstCell.value = raw;
          }
        }
        if (i === 0) {
          dstRow.getCell(1).value = new Date(`${g.date}T00:00:00.000Z`);
          setCellNumFmt(dstRow.getCell(1), 'dd/mm/yyyy');
        }
      }
      nextRow += g.rows.length;
    }
  }
}
