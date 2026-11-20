import type ExcelJS from 'exceljs';
import { normalizeHHMM, runMinutes, sumPauseRecordsMinutes, type PauseRecord } from '../entries/model';
import type { DayMeta, Matrix, Schedules } from './compute';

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

function cloneCellStyle(cell: ExcelJS.Cell): Partial<ExcelJS.Style> {
  return cell.style ? (JSON.parse(JSON.stringify(cell.style)) as Partial<ExcelJS.Style>) : {};
}

function setCellNumFmt(cell: ExcelJS.Cell, numFmt: string): void {
  if (cell.numFmt === numFmt) return;
  cell.style = {
    ...cloneCellStyle(cell),
    numFmt,
  };
}

function applyClosedSloseCell(cell: ExcelJS.Cell): void {
  detachSharedFormulaMaster(cell.worksheet, Number(cell.row), Number(cell.col));
  const base = cloneCellStyle(cell);
  const existingBorder =
    base.border && Object.keys(base.border).length > 0
      ? base.border
      : (JSON.parse(JSON.stringify(DEFAULT_THIN_BORDER)) as Partial<ExcelJS.Borders>);
  cell.value = CLOSED_CHUTE_MARKER;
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
  const existingBorder =
    base.border && Object.keys(base.border).length > 0
      ? base.border
      : (JSON.parse(JSON.stringify(DEFAULT_THIN_BORDER)) as Partial<ExcelJS.Borders>);
  cell.style = {
    ...base,
    numFmt: 'hh:mm',
    fill: JSON.parse(JSON.stringify(OPEN_RUN_FILL)) as ExcelJS.Fill,
    font: { bold: true, italic: false, color: { argb: 'FF212529' }, size: 10, name: 'Quattrocento Sans' },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: existingBorder,
  };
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
 * Cập nhật hoặc chèn dữ liệu của một ngày vào đúng 3 Sheet chuẩn của file Bao_Cao_van_hanh_Mang_Truot.xlsx:
 * 1. MA TRẬN GIỜ
 * 2. Báo Cáo Tổng Hợp
 * 3. Thời gian vận hành
 */
export function upsertDayIntoExcelWorkbook(wb: ExcelJS.Workbook, payload: DaySyncPayload): void {
  const { date, matrix, totalPassengers, meta, schedules } = payload;
  const dateObj = new Date(`${date}T00:00:00.000Z`);
  const counterRevenue = Number(meta?.counterRevenue);
  const hasCounterRevenue = Number.isFinite(counterRevenue) && counterRevenue > 0;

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
    if (matrixStartRow === -1) {
      if (insertStartRow !== -1) {
        wsMatrix.spliceRows(insertStartRow, 0, ...new Array(11).fill([]));
        shiftWorksheetAfterSplice(wsMatrix, insertStartRow, 11, 20);
        matrixStartRow = insertStartRow;
      } else {
        matrixStartRow = wsMatrix.rowCount + 1;
      }
      const prevStart = matrixStartRow > 14 ? matrixStartRow - 11 : matrixStartRow + 11;
      for (let i = 0; i < 11; i++) {
        const newRow = wsMatrix.getRow(matrixStartRow + i);
        if (prevStart >= 4 && prevStart + i <= wsMatrix.rowCount) {
          copyRowStyle(wsMatrix.getRow(prevStart + i), newRow, 20);
        }
      }
    }

    const lineCols = [
      { key: 'line1' as const, mang: 1 as const, s: 3, d: 4, p: 5 },
      { key: 'line2' as const, mang: 1 as const, s: 6, d: 7, p: 8 },
      { key: 'line3' as const, mang: 2 as const, s: 9, d: 10, p: 11 },
      { key: 'line4' as const, mang: 2 as const, s: 12, d: 13, p: 14 },
      { key: 'line5' as const, mang: 3 as const, s: 15, d: 16, p: 17 },
      { key: 'line6' as const, mang: 3 as const, s: 18, d: 19, p: 20 },
    ];

    for (let i = 0; i < SLOTS_EXCEL.length; i++) {
      const r = matrixStartRow + i;
      const row = wsMatrix.getRow(r);
      const slot = SLOTS_EXCEL[i]!;
      setCellValueSafely(wsMatrix, r, 1, dateObj);
      setCellNumFmt(row.getCell(1), 'dd/mm/yyyy');
      setCellValueSafely(wsMatrix, r, 2, slot.label);

      const slotRow = matrix[slot.id];
      for (const lc of lineCols) {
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
      setCellValueSafely(wsMatrix, sumR, c, {
        formula: `IF(COUNT(${colLet}${matrixStartRow}:${colLet}${sumR - 1})>0, SUM(${colLet}${matrixStartRow}:${colLet}${sumR - 1}), "")`,
        result: hasAny ? colSum : '',
      });
    }
  }

  // 2. Sheet: Báo Cáo Tổng Hợp
  const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp');
  if (wsSummary) {
    let summaryRowIdx = -1;
    let totalRowIdx = wsSummary.rowCount;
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
    setCellValueSafely(wsSummary, summaryRowIdx, 1, dateObj);
    setCellNumFmt(sRow.getCell(1), 'dd/mm/yyyy');
    setCellValueSafely(wsSummary, summaryRowIdx, 2, totalPassengers);
    setCellValueSafely(wsSummary, summaryRowIdx, 3, meta.cableCarVisitors > 0 ? meta.cableCarVisitors : null);
    setCellValueSafely(wsSummary, summaryRowIdx, 4, {
      formula: `IF(AND(ISNUMBER(B${summaryRowIdx}), ISNUMBER(C${summaryRowIdx}), C${summaryRowIdx}>0), B${summaryRowIdx}/C${summaryRowIdx}, "")`,
      result: meta.cableCarVisitors > 0 ? totalPassengers / meta.cableCarVisitors : '',
    });
    setCellValueSafely(wsSummary, summaryRowIdx, 5, meta.paidGateVisitors > 0 ? meta.paidGateVisitors : null);
    if (date >= '2026-02-12') {
      const fResult =
        meta.paidGateVisitors > 0
          ? Math.max(0, totalPassengers - meta.paidGateVisitors)
          : meta.freeGateVisitors > 0
            ? meta.freeGateVisitors
            : '';
      const fallbackExpr = meta.freeGateVisitors > 0 && meta.paidGateVisitors <= 0 ? String(meta.freeGateVisitors) : '""';
      setCellValueSafely(wsSummary, summaryRowIdx, 6, {
        formula: `IF(AND(ISNUMBER(B${summaryRowIdx}), ISNUMBER(E${summaryRowIdx})), MAX(0, B${summaryRowIdx}-E${summaryRowIdx}), ${fallbackExpr})`,
        result: fResult,
      });
    } else {
      setCellValueSafely(wsSummary, summaryRowIdx, 6, meta.freeGateVisitors > 0 ? meta.freeGateVisitors : null);
    }
    setCellValueSafely(wsSummary, summaryRowIdx, 7, meta.nightComboVisitors > 0 ? meta.nightComboVisitors : null);

    // Doanh thu máng 1 (Cột 8), máng 2 (Cột 9), máng 3 (Cột 10) & Tổng doanh thu (Cột 11)
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    for (const slot of SLOTS_EXCEL) {
      const sr = matrix[slot.id];
      if (sr) {
        p1 += (sr.line1?.passengers ?? 0) + (sr.line2?.passengers ?? 0);
        p2 += (sr.line3?.passengers ?? 0) + (sr.line4?.passengers ?? 0);
        p3 += (sr.line5?.passengers ?? 0) + (sr.line6?.passengers ?? 0);
      }
    }
    const pSum = p1 + p2 + p3 > 0 ? p1 + p2 + p3 : totalPassengers;

    if (hasCounterRevenue) {
      if (pSum > 0) {
        const rev1 = Math.round((counterRevenue * p1) / pSum);
        const rev2 = Math.round((counterRevenue * p2) / pSum);
        const rev3 = Math.max(0, counterRevenue - rev1 - rev2);
        setCellValueSafely(wsSummary, summaryRowIdx, 8, p1 > 0 ? rev1 : 0);
        setCellValueSafely(wsSummary, summaryRowIdx, 9, p2 > 0 ? rev2 : 0);
        setCellValueSafely(wsSummary, summaryRowIdx, 10, p3 > 0 ? rev3 : 0);
      } else {
        setCellValueSafely(wsSummary, summaryRowIdx, 8, 0);
        setCellValueSafely(wsSummary, summaryRowIdx, 9, 0);
        setCellValueSafely(wsSummary, summaryRowIdx, 10, 0);
      }
      setCellValueSafely(wsSummary, summaryRowIdx, 11, counterRevenue);
    } else {
      setCellValueSafely(wsSummary, summaryRowIdx, 8, null);
      setCellValueSafely(wsSummary, summaryRowIdx, 9, null);
      setCellValueSafely(wsSummary, summaryRowIdx, 10, null);
      setCellValueSafely(wsSummary, summaryRowIdx, 11, null);
    }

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
      setCellValueSafely(wsSummary, totalRowIdx, c, { formula: `SUM(${cl}3:${cl}${lastDataRow})`, result: calcSum(c) });
    }
  }

  // 3. Sheet: Thời gian vận hành
  const wsSched = wb.getWorksheet('Thời gian vận hành');
  if (wsSched) {
    let schedRowIdx = -1;
    let insertIdx = -1;
    let lastDateRow = 4;
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const d = parseExcelDate(wsSched.getRow(r).getCell(1).value);
      if (d === date) {
        schedRowIdx = r;
        break;
      }
      if (d !== null && d > date && insertIdx === -1) {
        insertIdx = r;
      }
      if (d !== null) {
        lastDateRow = r;
      }
    }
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
        schedRowIdx = lastDateRow + 1;
        if (schedRowIdx > 5) {
          copyRowStyle(wsSched.getRow(schedRowIdx - 1), wsSched.getRow(schedRowIdx), 40);
        }
      }
    }

    const scRow = wsSched.getRow(schedRowIdx);
    setCellValueSafely(wsSched, schedRowIdx, 1, dateObj);
    setCellNumFmt(scRow.getCell(1), 'dd/mm/yyyy');

    const mangOffsets = [
      { mang: 1 as const, base: 0, line1: 'line1', line2: 'line2' },
      { mang: 2 as const, base: 13, line1: 'line3', line2: 'line4' },
      { mang: 3 as const, base: 26, line1: 'line5', line2: 'line6' },
    ];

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
      if (!hasCounterRevenue) {
        applyClosedSloseCell(runCell);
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

/**
 * Đối chiếu toàn bộ các dòng lịch sử trên sheet "Thời gian vận hành" với "Báo Cáo Tổng Hợp":
 * Bất kỳ ngày nào không có dữ liệu DOANH THU TẠI QUẦY (không có bản ghi hoặc cột 8–11 đều trống/0)
 * được đánh dấu "SLOSE" nền đỏ ở cả 3 cột Giờ chạy Máng (14/N, 27/AA, 40/AN).
 */
export function reconcileClosedDaysWithoutCounterRevenue(wb: ExcelJS.Workbook): void {
  const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp');
  const wsSched = wb.getWorksheet('Thời gian vận hành');
  if (!wsSched) return;

  const revenueByDate = new Map<string, boolean>();
  if (wsSummary) {
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const row = wsSummary.getRow(r);
      const v1 = row.getCell(1).value;
      if (String(v1 ?? '').trim() === 'Tổng cộng') break;
      const d = parseExcelDate(v1);
      if (!d) continue;
      const hasRev = [8, 9, 10, 11].some((c) => numCellVal(row.getCell(c).value) > 0);
      revenueByDate.set(d, hasRev);
    }
  }

  for (let r = 5; r <= wsSched.rowCount; r++) {
    const row = wsSched.getRow(r);
    const d = parseExcelDate(row.getCell(1).value);
    if (!d) continue;
    if (!revenueByDate.get(d)) {
      applyClosedSloseCell(row.getCell(14));
      applyClosedSloseCell(row.getCell(27));
      applyClosedSloseCell(row.getCell(40));
    }
  }
}
