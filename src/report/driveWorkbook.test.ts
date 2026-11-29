import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { emptyMatrix } from './compute';
import {
  CLOSED_CHUTE_MARKER,
  PER_CHUTE_CLOSED_MARKER,
  filterWorkbookByDateRange,
  isNonOperatingPayload,
  reconcileClosedDaysWithoutCounterRevenue,
  upsertDayIntoExcelWorkbook,
  type DaySyncPayload,
} from './driveWorkbook';

function makePayload(overrides: Partial<DaySyncPayload> = {}): DaySyncPayload {
  return {
    date: '2026-11-10',
    matrix: emptyMatrix(),
    totalPassengers: 0,
    meta: {
      cableCarVisitors: 0,
      paidGateVisitors: 0,
      freeGateVisitors: 0,
      nightComboVisitors: 0,
      counterRevenue: 0,
    },
    schedules: {
      1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
    },
    closed: false,
    ...overrides,
  };
}

function getSolidFillArgb(cell: ExcelJS.Cell): string | undefined {
  const fill = cell.fill as ExcelJS.FillPattern | undefined;
  return fill?.fgColor?.argb;
}

function findRowByDate(ws: ExcelJS.Worksheet, dateStr: string, startRow = 5): ExcelJS.Row {
  for (let r = startRow; r <= ws.rowCount; r++) {
    const v = ws.getRow(r).getCell(1).value;
    if (v instanceof Date && v.toISOString().slice(0, 10) === dateStr) {
      return ws.getRow(r);
    }
    if (typeof v === 'string' && v.slice(0, 10) === dateStr) {
      return ws.getRow(r);
    }
  }
  throw new Error(`Date ${dateStr} not found in worksheet ${ws.name}`);
}

describe('R1: SLOSE closed days in Thời gian vận hành (driveWorkbook)', () => {
  it('marks Giờ chạy Máng cols (14, 27, 40) as SLOSE with red fill when counterRevenue is 0 or missing', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    upsertDayIntoExcelWorkbook(wb, makePayload({ date: '2026-11-09' }));
    const wsSched = wb.getWorksheet('Thời gian vận hành')!;
    const row09 = findRowByDate(wsSched, '2026-11-09');

    for (const col of [14, 27, 40]) {
      const cell = row09.getCell(col);
      expect(cell.value).toBe(CLOSED_CHUTE_MARKER);
      expect(cell.numFmt).toBe('General');
      expect(getSolidFillArgb(cell)).toBe('FFFF0000');
      expect(cell.font?.italic).toBe(true);
      expect(cell.font?.bold).toBe(false);
      expect(cell.alignment?.horizontal).toBe('center');
      expect(cell.alignment?.vertical).toBe('middle');
    }

    // Other columns (open/close times) on closed rows remain untouched
    expect(row09.getCell(2).value).toBeInstanceOf(Date);
    expect(row09.getCell(3).value).toBeInstanceOf(Date);
  });

  it('treats NaN or negative counterRevenue as closed SLOSE', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        meta: {
          cableCarVisitors: 100,
          paidGateVisitors: 0,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: Number.NaN,
        },
      }),
    );
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-11',
        meta: {
          cableCarVisitors: 100,
          paidGateVisitors: 0,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: -5000,
        },
      }),
    );
    const wsSched = wb.getWorksheet('Thời gian vận hành')!;
    const row10 = findRowByDate(wsSched, '2026-11-10');
    const row11 = findRowByDate(wsSched, '2026-11-11');
    for (const row of [row10, row11]) {
      expect(row.getCell(14).value).toBe('SLOSE');
      expect(row.getCell(27).value).toBe('SLOSE');
      expect(row.getCell(40).value).toBe('SLOSE');
    }
  });

  it('restores open-day style (#FFFFFDF0, bold, non-italic, hh:mm) after a SLOSE row and on closed->open re-upsert', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    // First insert 2026-11-09 as closed (SLOSE)
    upsertDayIntoExcelWorkbook(wb, makePayload({ date: '2026-11-09' }));
    // Next insert 2026-11-10 as open (counterRevenue > 0) — copies row style from 2026-11-09!
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        totalPassengers: 500,
        meta: {
          cableCarVisitors: 1000,
          paidGateVisitors: 450,
          freeGateVisitors: 50,
          nightComboVisitors: 0,
          counterRevenue: 150000000,
        },
        closed: true,
      }),
    );

    const wsSched = wb.getWorksheet('Thời gian vận hành')!;
    const openRow = findRowByDate(wsSched, '2026-11-10');
    for (const col of [14, 27, 40]) {
      const cell = openRow.getCell(col);
      expect(typeof cell.value).toBe('object');
      expect((cell.value as { formula?: string }).formula).toContain('IF(');
      expect(cell.numFmt).toBe('hh:mm');
      expect(getSolidFillArgb(cell)).toBe('FFFFFDF0');
      expect(cell.font?.italic).toBe(false);
      expect(cell.font?.bold).toBe(true);
    }

    // Re-upsert 2026-11-09 from closed -> open
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-09',
        totalPassengers: 300,
        meta: {
          cableCarVisitors: 800,
          paidGateVisitors: 300,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 90000000,
        },
        closed: true,
      }),
    );
    const reopenedRow = findRowByDate(wsSched, '2026-11-09');
    for (const col of [14, 27, 40]) {
      const cell = reopenedRow.getCell(col);
      expect(typeof cell.value).toBe('object');
      expect((cell.value as { formula?: string }).formula).toContain('IF(');
      expect(cell.numFmt).toBe('hh:mm');
      expect(getSolidFillArgb(cell)).toBe('FFFFFDF0');
      expect(cell.font?.italic).toBe(false);
      expect(cell.font?.bold).toBe(true);
    }
  });

  it('reconcileClosedDaysWithoutCounterRevenue marks historical revenue-less rows SLOSE while preserving 2026-11-06', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    // Upsert 2026-11-06 with counterRevenue > 0 (since raw template has null revenue on row 312)
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-06',
        totalPassengers: 1847,
        meta: {
          cableCarVisitors: 5200,
          paidGateVisitors: 1750,
          freeGateVisitors: 97,
          nightComboVisitors: 0,
          counterRevenue: 122290000,
        },
        closed: true,
      }),
    );

    reconcileClosedDaysWithoutCounterRevenue(wb);

    const wsSched = wb.getWorksheet('Thời gian vận hành')!;
    // Historical closed/revenue-less rows in template (e.g., 2026-01-02 row 6, 2026-09-11 row 261, 2026-09-12 row 262)
    for (const r of [6, 261, 262]) {
      for (const col of [14, 27, 40]) {
        const cell = wsSched.getRow(r).getCell(col);
        expect(cell.value).toBe('SLOSE');
        expect(getSolidFillArgb(cell)).toBe('FFFF0000');
      }
    }

    // 2026-11-06 (row 325) has counterRevenue > 0, so it must NOT be marked SLOSE
    const row325 = findRowByDate(wsSched, '2026-11-06');
    for (const col of [14, 27, 40]) {
      expect(row325.getCell(col).value).not.toBe('SLOSE');
      expect((row325.getCell(col).value as { formula?: string }).formula).toContain('IF(');
    }
  });

  it('R2 alignment: respects 1-line vs overlap vs legacy pausedMinutes in Giờ chạy Máng result & formula', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        meta: {
          cableCarVisitors: 1000,
          paidGateVisitors: 500,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 100000000,
        },
        schedules: {
          // Mang 1: 08:30-17:30 (540m) with 1-line maintenance (30m -> NOT subtracted) + overlapping rain+both (60m union) = 480m (08:00)
          1: {
            openTime: '08:30',
            closeTime: '17:30',
            pausedMinutes: 60,
            pauseLogs: [
              { id: '1', category: 'maintenance', lineScope: 'line1', startTime: '09:00', endTime: '09:30', durationMinutes: 30, note: '' },
              { id: '2', category: 'rain', startTime: '14:00', endTime: '15:00', durationMinutes: 60, note: '' },
              { id: '3', category: 'technical', lineScope: 'both', startTime: '14:15', endTime: '14:45', durationMinutes: 30, note: '' },
            ],
          },
          // Mang 2: overlapping line3 (09:00-10:00) + line4 (09:30-10:30) = 30m overlap; 08:30-17:00 (510m) - 30m = 480m (08:00)
          2: {
            openTime: '08:30',
            closeTime: '17:00',
            pausedMinutes: 30,
            pauseLogs: [
              { id: '4', category: 'maintenance', lineScope: 'line3', startTime: '09:00', endTime: '10:00', durationMinutes: 60, note: '' },
              { id: '5', category: 'technical', lineScope: 'line4', startTime: '09:30', endTime: '10:30', durationMinutes: 60, note: '' },
            ],
          },
          // Mang 3: legacy pausedMinutes=45 with pauseLogs undefined; 08:30-19:00 (630m) - 45m = 585m (09:45)
          3: {
            openTime: '08:30',
            closeTime: '19:00',
            pausedMinutes: 45,
          },
        },
      }),
    );

    const wsSched = wb.getWorksheet('Thời gian vận hành')!;
    const row = findRowByDate(wsSched, '2026-11-10');

    const r1 = row.getCell(14).value as { formula: string; result: Date };
    expect(r1.result.getUTCHours()).toBe(8);
    expect(r1.result.getUTCMinutes()).toBe(0);
    expect(r1.formula).toContain('-60/1440');

    const r2 = row.getCell(27).value as { formula: string; result: Date };
    expect(r2.result.getUTCHours()).toBe(8);
    expect(r2.result.getUTCMinutes()).toBe(0);
    expect(r2.formula).toContain('-30/1440');

    const r3 = row.getCell(40).value as { formula: string; result: Date };
    expect(r3.result.getUTCHours()).toBe(9);
    expect(r3.result.getUTCMinutes()).toBe(45);
    expect(r3.formula).toContain('-45/1440');
  });

  it('keeps exactly one Tổng cộng row with non-doubled sums across multi-day and open<->closed re-upserts', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    const getTotalRows = () => {
      const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp')!;
      const rows: number[] = [];
      for (let r = 1; r <= wsSummary.rowCount; r++) {
        if (String(wsSummary.getRow(r).getCell(1).value ?? '').trim() === 'Tổng cộng') {
          rows.push(r);
        }
      }
      return { wsSummary, rows };
    };

    const sumCol11 = (wsSummary: ExcelJS.Worksheet, lastDataRow: number) => {
      let total = 0;
      for (let r = 3; r <= lastDataRow; r++) {
        const v = wsSummary.getRow(r).getCell(11).value;
        if (typeof v === 'number') total += v;
        else if (v && typeof v === 'object' && 'result' in v && typeof v.result === 'number') total += v.result;
      }
      return total;
    };

    // Re-upsert existing template row 2026-11-06 + add 2026-11-07 and 2026-11-09
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-06',
        totalPassengers: 1847,
        meta: { cableCarVisitors: 5200, paidGateVisitors: 1750, freeGateVisitors: 97, nightComboVisitors: 0, counterRevenue: 122290000 },
        closed: true,
      }),
    );
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-07',
        totalPassengers: 5755,
        meta: { cableCarVisitors: 8000, paidGateVisitors: 5000, freeGateVisitors: 755, nightComboVisitors: 0, counterRevenue: 388850000 },
        closed: true,
      }),
    );
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-09',
        totalPassengers: 0,
        meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0 },
        closed: false,
      }),
    );

    let { wsSummary, rows } = getTotalRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!).toBeLessThan(1000);
    const baseTotalRow = rows[0]!;
    const baseK = wsSummary.getRow(baseTotalRow).getCell(11).value as { formula: string; result: number };
    expect(baseK.formula).toBe(`SUM(K3:K${baseTotalRow - 1})`);
    expect(baseK.result).toBe(sumCol11(wsSummary, baseTotalRow - 1));

    // Toggle 2026-11-09 from closed -> open (+90,000,000), then back open -> closed (-90,000,000)
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-09',
        totalPassengers: 300,
        meta: { cableCarVisitors: 800, paidGateVisitors: 300, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 90000000 },
        closed: true,
      }),
    );
    ({ wsSummary, rows } = getTotalRows());
    expect(rows).toEqual([baseTotalRow]);
    const openedK = wsSummary.getRow(baseTotalRow).getCell(11).value as { formula: string; result: number };
    expect(openedK.result).toBe(baseK.result + 90000000);

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-09',
        totalPassengers: 0,
        meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0 },
        closed: false,
      }),
    );
    ({ wsSummary, rows } = getTotalRows());
    expect(rows).toEqual([baseTotalRow]);
    const reclosedK = wsSummary.getRow(baseTotalRow).getCell(11).value as { formula: string; result: number };
    expect(reclosedK.result).toBe(baseK.result);
    expect(reclosedK.result).toBe(sumCol11(wsSummary, baseTotalRow - 1));
  });

  it('marks individual closed chutes as CLOSE on open day when chute open/close is 00:00/00:00 or empty and normalizes unpadded HH:mm', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        meta: {
          cableCarVisitors: 1000,
          paidGateVisitors: 500,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 100000000,
        },
        schedules: {
          1: { openTime: '00:00', closeTime: '00:00', pausedMinutes: 0, pauseLogs: [] },
          2: { openTime: '8:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
          3: { openTime: '', closeTime: '', pausedMinutes: 0, pauseLogs: [] },
        },
      }),
    );

    const wsSched = wb.getWorksheet('Thời gian vận hành')!;
    const row = findRowByDate(wsSched, '2026-11-10');

    expect(row.getCell(14).value).toBe(PER_CHUTE_CLOSED_MARKER);
    expect(getSolidFillArgb(row.getCell(14))).toBe('FFFF0000');

    const m2Open = row.getCell(15).value;
    expect(m2Open).toBeInstanceOf(Date);
    const m2 = row.getCell(27).value as { formula: string; result: Date };
    expect(m2.result).toBeInstanceOf(Date);
    expect(m2.result.getUTCHours()).toBe(8);
    expect(m2.result.getUTCMinutes()).toBe(30);
    expect(getSolidFillArgb(row.getCell(27))).toBe('FFFFFDF0');

    expect(row.getCell(40).value).toBe(PER_CHUTE_CLOSED_MARKER);
    expect(getSolidFillArgb(row.getCell(40))).toBe('FFFF0000');

    const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const sumRow = findRowByDate(wsSummary, '2026-11-10', 3);
    expect(sumRow.getCell(8).value).toBe(PER_CHUTE_CLOSED_MARKER);
    expect(getSolidFillArgb(sumRow.getCell(8))).toBe('FFFF0000');
    expect(sumRow.getCell(9).value).toBe(0);
    expect(sumRow.getCell(10).value).toBe(PER_CHUTE_CLOSED_MARKER);
    expect(getSolidFillArgb(sumRow.getCell(10))).toBe('FFFF0000');
    expect(sumRow.getCell(11).value).toBe(100000000);

    const wsMatrix = wb.getWorksheet('MA TRẬN GIỜ')!;
    let matrixStart = -1;
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      const v = wsMatrix.getRow(r).getCell(1).value;
      if (v instanceof Date && v.toISOString().slice(0, 10) === '2026-11-10') {
        matrixStart = r;
        break;
      }
    }
    expect(matrixStart).toBeGreaterThan(3);
    const matrixTotalRow = wsMatrix.getRow(matrixStart + 10);
    for (const c of [5, 8, 17, 20]) {
      expect(matrixTotalRow.getCell(c).value).toBe(PER_CHUTE_CLOSED_MARKER);
      expect(getSolidFillArgb(matrixTotalRow.getCell(c))).toBe('FFFF0000');
    }
    for (const c of [11, 14]) {
      expect((matrixTotalRow.getCell(c).value as { formula?: string }).formula).toContain('SUM(');
    }
  });

  it('inserts historical gap date (2026-11-08 after 2026-11-09 & 2026-11-10) with shifted formulas & chronological order across all 3 sheets', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    // Baseline template ends at 2026-11-06 (MA TRẬN GIỜ 3095..3105, Báo Cáo Tổng Hợp 312, Thời gian vận hành 325)
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-07',
        totalPassengers: 1000,
        meta: { cableCarVisitors: 2000, paidGateVisitors: 900, freeGateVisitors: 100, nightComboVisitors: 0, counterRevenue: 70000000 },
        closed: true,
      }),
    );
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-09',
        totalPassengers: 500,
        meta: { cableCarVisitors: 1000, paidGateVisitors: 450, freeGateVisitors: 50, nightComboVisitors: 0, counterRevenue: 35000000 },
        closed: true,
      }),
    );
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        totalPassengers: 600,
        meta: { cableCarVisitors: 1200, paidGateVisitors: 550, freeGateVisitors: 50, nightComboVisitors: 0, counterRevenue: 42000000 },
        closed: true,
      }),
    );

    // Round-trip through writeBuffer + load before inserting gap date 2026-11-08
    const midBuf = await wb.xlsx.writeBuffer();
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(midBuf);

    upsertDayIntoExcelWorkbook(
      wb2,
      makePayload({
        date: '2026-11-08',
        totalPassengers: 650,
        meta: { cableCarVisitors: 1300, paidGateVisitors: 600, freeGateVisitors: 50, nightComboVisitors: 0, counterRevenue: 75000000 },
        closed: true,
      }),
    );

    const finalBuf = await wb2.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(finalBuf);

    // 1. MA TRẬN GIỜ: 2026-11-08 at 3117..3127, 2026-11-09 at 3128..3138, 2026-11-10 at 3139..3149
    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;
    const findBlockStart = (dateStr: string) => {
      for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
        const v = wsMatrix.getRow(r).getCell(1).value;
        if (v instanceof Date && v.toISOString().slice(0, 10) === dateStr) return r;
      }
      throw new Error(`Matrix block ${dateStr} not found`);
    };

    const start08 = findBlockStart('2026-11-08');
    const start09 = findBlockStart('2026-11-09');
    const start10 = findBlockStart('2026-11-10');
    expect(start09).toBe(start08 + 11);
    expect(start10).toBe(start09 + 11);

    expect(wsMatrix.getRow(start09).getCell(5).formula).toBe(`IF(COUNT(C${start09}:D${start09})>0, C${start09}+D${start09}*2, "")`);
    expect(wsMatrix.getRow(start09 + 10).getCell(3).formula).toBe(`IF(COUNT(C${start09}:C${start09 + 9})>0, SUM(C${start09}:C${start09 + 9}), "")`);
    expect(wsMatrix.getRow(start10).getCell(5).formula).toBe(`IF(COUNT(C${start10}:D${start10})>0, C${start10}+D${start10}*2, "")`);
    expect(wsMatrix.getRow(start10 + 10).getCell(3).formula).toBe(`IF(COUNT(C${start10}:C${start10 + 9})>0, SUM(C${start10}:C${start10 + 9}), "")`);

    // 2. Báo Cáo Tổng Hợp: 2026-11-08 at 314, 2026-11-09 at 315, 2026-11-10 at 316, single Tổng cộng at bottom
    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    expect((wsSummary.getRow(314).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-11-08');
    expect((wsSummary.getRow(315).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-11-09');
    expect((wsSummary.getRow(316).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-11-10');

    expect(wsSummary.getRow(315).getCell(4).formula).toBe('IF(AND(ISNUMBER(B315), ISNUMBER(C315), C315>0), B315/C315, "")');
    expect(wsSummary.getRow(315).getCell(6).formula).toBe('IF(AND(ISNUMBER(B315), ISNUMBER(E315)), MAX(0, B315-E315), "")');
    expect(wsSummary.getRow(316).getCell(4).formula).toBe('IF(AND(ISNUMBER(B316), ISNUMBER(C316), C316>0), B316/C316, "")');
    expect(wsSummary.getRow(316).getCell(6).formula).toBe('IF(AND(ISNUMBER(B316), ISNUMBER(E316)), MAX(0, B316-E316), "")');

    const totalRows: number[] = [];
    for (let r = 1; r <= wsSummary.rowCount; r++) {
      if (String(wsSummary.getRow(r).getCell(1).value ?? '').trim() === 'Tổng cộng') totalRows.push(r);
    }
    expect(totalRows).toHaveLength(1);
    const totalRowIdx = totalRows[0]!;
    const totB = wsSummary.getRow(totalRowIdx).getCell(2).value as { formula: string; result: number };
    expect(totB.formula).toBe(`SUM(B3:B${totalRowIdx - 1})`);
    const totK = wsSummary.getRow(totalRowIdx).getCell(11).value as { formula: string; result: number };
    expect(totK.formula).toBe(`SUM(K3:K${totalRowIdx - 1})`);

    // 3. Thời gian vận hành: chronological order 2026-11-07 (326), 2026-11-08 (327), 2026-11-09 (328), 2026-11-10 (329)
    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;
    expect((wsSched.getRow(326).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-11-07');
    expect((wsSched.getRow(327).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-11-08');
    expect((wsSched.getRow(328).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-11-09');
    expect((wsSched.getRow(329).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-11-10');

    expect(wsSched.getRow(328).getCell(14).formula).toContain('B328');
    expect(wsSched.getRow(328).getCell(27).formula).toContain('O328');
    expect(wsSched.getRow(328).getCell(40).formula).toContain('AB328');
    expect(wsSched.getRow(329).getCell(14).formula).toContain('B329');
    expect(wsSched.getRow(329).getCell(27).formula).toContain('O329');
    expect(wsSched.getRow(329).getCell(40).formula).toContain('AB329');
  });

  it('inserts an early template gap date (2026-01-02) cleanly with sharedFormula chains intact across round-trip', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-01-02',
        totalPassengers: 420,
        meta: { cableCarVisitors: 900, paidGateVisitors: 400, freeGateVisitors: 20, nightComboVisitors: 0, counterRevenue: 28000000 },
        closed: true,
      }),
    );

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;
    // 2026-01-02 updated at row 15..25; 2026-01-03 block at 26..36; 2026-01-04 block at 37..47
    expect((wsMatrix.getRow(15).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-01-02');
    expect(wsMatrix.getRow(26).getCell(5).formula).toBe('IF(COUNT(C26:D26)>0, C26+D26*2, "")');
    expect(wsMatrix.getRow(27).getCell(5).formula).toBe('IF(COUNT(C27:D27)>0, C27+D27*2, "")');
    expect(wsMatrix.getRow(36).getCell(3).formula).toBe('IF(COUNT(C26:C35)>0, SUM(C26:C35), "")');
    expect(wsMatrix.getRow(47).getCell(5).formula).toBe('IF(COUNT(E37:E46)>0, SUM(E37:E46), "")');

    // 2026-01-02 already exists at row 6 in Thời gian vận hành, so test inserting 2025-12-31 before row 5 (edge case insertIdx === 5)
    upsertDayIntoExcelWorkbook(
      outWb,
      makePayload({
        date: '2025-12-31',
        totalPassengers: 100,
        meta: { cableCarVisitors: 200, paidGateVisitors: 100, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 7000000 },
        closed: true,
      }),
    );
    const buf2 = await outWb.xlsx.writeBuffer();
    const outWb2 = new ExcelJS.Workbook();
    await outWb2.xlsx.load(buf2);
    const wsSched2 = outWb2.getWorksheet('Thời gian vận hành')!;
    expect((wsSched2.getRow(5).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2025-12-31');
    expect((wsSched2.getRow(6).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-01-01');
    expect(wsSched2.getRow(6).getCell(14).formula).toContain('B6');
    expect(wsSched2.getRow(7).getCell(14).formula).toContain('B7');
  });

  it('reconcileClosedDaysWithoutCounterRevenue clones cell.style without bleeding red SLOSE fill into 2026-11-06 or other open rows across round-trip', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-06',
        totalPassengers: 1847,
        meta: {
          cableCarVisitors: 5200,
          paidGateVisitors: 1750,
          freeGateVisitors: 97,
          nightComboVisitors: 0,
          counterRevenue: 122290000,
        },
        closed: true,
      }),
    );

    reconcileClosedDaysWithoutCounterRevenue(wb);

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);
    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;

    let openWithRedFill = 0;
    let openChecked = 0;
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const row = wsSched.getRow(r);
      const v1 = row.getCell(1).value;
      if (!v1) continue;
      for (const col of [14, 27, 40]) {
        const cell = row.getCell(col);
        if (cell.value !== CLOSED_CHUTE_MARKER && cell.value !== PER_CHUTE_CLOSED_MARKER) {
          openChecked++;
          if (getSolidFillArgb(cell) === 'FFFF0000') {
            openWithRedFill++;
          }
        }
      }
    }
    expect(openChecked).toBeGreaterThan(800);
    expect(openWithRedFill).toBe(0);

    const row5 = findRowByDate(wsSched, '2026-01-01');
    const row325 = findRowByDate(wsSched, '2026-11-06');
    for (const row of [row5, row325]) {
      for (const col of [14, 27, 40]) {
        const cell = row.getCell(col);
        expect(cell.value).not.toBe(CLOSED_CHUTE_MARKER);
        expect(getSolidFillArgb(cell)).toBe('FFFFFDF0');
        expect(cell.font?.bold).toBe(true);
        expect(cell.font?.italic).not.toBe(true);
        expect(cell.numFmt).toBe('hh:mm');
      }
    }
  });

  it('detaches sharedFormula masters before overwriting on 2026-01-01, 2026-08-02 (open & closed), and 2026-09-25 (closed) across round-trip', { timeout: 15_000 }, async () => {
    const templateWb = new ExcelJS.Workbook();
    await templateWb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
    const templateSched = templateWb.getWorksheet('Thời gian vận hành')!;
    const templateSummary = templateWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const origN220Formula = templateSched.getRow(220).getCell(14).formula;
    const origN284Formula = templateSched.getRow(284).getCell(14).formula;
    const origD4Formula = templateSummary.getRow(4).getCell(4).formula;
    const origK6Formula = templateSummary.getRow(6).getCell(11).formula;

    // 1. Re-upsert 2026-01-01 (open: masters D3, K3, N5, AA5, AN5) + reconcile
    {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
      upsertDayIntoExcelWorkbook(
        wb,
        makePayload({
          date: '2026-01-01',
          totalPassengers: 400,
          meta: { cableCarVisitors: 1000, paidGateVisitors: 400, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 50000000 },
          closed: true,
        }),
      );
      reconcileClosedDaysWithoutCounterRevenue(wb);
      const buf = await wb.xlsx.writeBuffer();
      const outWb = new ExcelJS.Workbook();
      await outWb.xlsx.load(buf);
      const outSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
      expect(outSummary.getRow(4).getCell(4).formula).toBe(origD4Formula);
      expect(outSummary.getRow(4).getCell(11).value).toBe('SLOSE');
      expect(outSummary.getRow(6).getCell(11).formula).toBe(origK6Formula);
    }

    // 2. Re-upsert 2026-01-01 (closed: counterRevenue = 0) + reconcile
    {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
      upsertDayIntoExcelWorkbook(
        wb,
        makePayload({
          date: '2026-01-01',
          totalPassengers: 0,
          meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0 },
          closed: false,
        }),
      );
      reconcileClosedDaysWithoutCounterRevenue(wb);
      const buf = await wb.xlsx.writeBuffer();
      const outWb = new ExcelJS.Workbook();
      await outWb.xlsx.load(buf);
      expect(outWb.getWorksheet('Thời gian vận hành')!.getRow(5).getCell(14).value).toBe('SLOSE');
      expect(outWb.getWorksheet('Báo Cáo Tổng Hợp')!.getRow(3).getCell(11).value).toBe('SLOSE');
      expect(outWb.getWorksheet('Báo Cáo Tổng Hợp')!.getRow(6).getCell(11).formula).toBe(origK6Formula);
    }

    // 3. Re-upsert 2026-08-02 (open: masters N219:N253) — must NOT re-promote N219 or overwrite N220..N253
    {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
      upsertDayIntoExcelWorkbook(
        wb,
        makePayload({
          date: '2026-08-02',
          totalPassengers: 350,
          meta: { cableCarVisitors: 900, paidGateVisitors: 350, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 50000000 },
          closed: true,
        }),
      );
      const buf = await wb.xlsx.writeBuffer();
      const outWb = new ExcelJS.Workbook();
      await outWb.xlsx.load(buf);
      const outSched = outWb.getWorksheet('Thời gian vận hành')!;
      expect(outSched.getRow(220).getCell(14).formula).toBe(origN220Formula);
      expect(outSched.getRow(253).getCell(14).formula).toBe(templateSched.getRow(253).getCell(14).formula);
    }

    // 4. Re-upsert 2026-08-02 (closed) & 2026-09-25 (closed: masters N283:N325) + reconcile
    {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
      upsertDayIntoExcelWorkbook(
        wb,
        makePayload({
          date: '2026-08-02',
          totalPassengers: 0,
          meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0 },
          closed: false,
        }),
      );
      upsertDayIntoExcelWorkbook(
        wb,
        makePayload({
          date: '2026-09-25',
          totalPassengers: 0,
          meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0 },
          closed: false,
        }),
      );
      reconcileClosedDaysWithoutCounterRevenue(wb);
      const buf = await wb.xlsx.writeBuffer();
      const outWb = new ExcelJS.Workbook();
      await outWb.xlsx.load(buf);
      const outSched = outWb.getWorksheet('Thời gian vận hành')!;
      expect(outSched.getRow(219).getCell(14).value).toBe('SLOSE');
      expect(outSched.getRow(220).getCell(14).formula).toBe(origN220Formula);
      expect(outSched.getRow(283).getCell(14).value).toBe('SLOSE');
      expect(outSched.getRow(284).getCell(14).formula).toBe(origN284Formula);
    }
  });

  it('R3: marks SLOSE with red fill FFFF0000 across all 3 sheets and preserves historical H/I/J/K, B, C, and multi-row pauses', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    // Re-upsert 2026-01-01 with preserveHistorical: true and same total revenue -> must preserve H=231540000, I=null, J=236310000
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-01-01',
        totalPassengers: 0,
        meta: {
          cableCarVisitors: 0,
          paidGateVisitors: 0,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 467850000,
        },
        closed: true,
      }),
      { preserveHistorical: true },
    );

    const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const row0101 = findRowByDate(wsSummary, '2026-01-01', 3);
    expect(row0101.getCell(2).value).toBe(6012);
    expect(row0101.getCell(3).value).toBe(13895);
    expect(row0101.getCell(8).value).toBe(231540000);
    expect(row0101.getCell(10).value).toBe(236310000);

    // Reconcile non-operating days across all 3 sheets (e.g. 2026-01-02 and 2026-09-11)
    reconcileClosedDaysWithoutCounterRevenue(wb, { fromDate: '2026-01-01', toDate: '2026-09-15', fillMissingDates: true });

    // 2026-01-02: Báo Cáo Tổng Hợp keeps C=9520 and marks K='SLOSE' (FFFF0000)
    const row0102 = findRowByDate(wsSummary, '2026-01-02', 3);
    expect(row0102.getCell(3).value).toBe(9520);
    expect(row0102.getCell(11).value).toBe('SLOSE');
    expect(getSolidFillArgb(row0102.getCell(11))).toBe('FFFF0000');

    // 2026-01-02: MA TRẬN GIỜ block inserted chronologically with null inputs & SLOSE on Tổng passenger cols
    const wsMatrix = wb.getWorksheet('MA TRẬN GIỜ')!;
    let start0102 = -1;
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      const v = wsMatrix.getRow(r).getCell(1).value;
      if (v instanceof Date && v.toISOString().slice(0, 10) === '2026-01-02') {
        start0102 = r;
        break;
      }
    }
    expect(start0102).toBe(15);
    expect(wsMatrix.getRow(start0102).getCell(3).value).toBeNull();
    expect(wsMatrix.getRow(start0102).getCell(4).value).toBeNull();
    expect(wsMatrix.getRow(start0102).getCell(5).result).toBe('');
    for (const c of [5, 8, 11, 14, 17, 20]) {
      const cell = wsMatrix.getRow(start0102 + 10).getCell(c);
      expect(cell.value).toBe('SLOSE');
      expect(getSolidFillArgb(cell)).toBe('FFFF0000');
    }

    // Filter [2026-09-10, 2026-09-13] preserves multi-row continuation pauses on 2026-09-10 & 2026-09-13 and shifts SUM(F...)
    filterWorkbookByDateRange(wb, '2026-09-10', '2026-09-13');
    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const outSched = outWb.getWorksheet('Thời gian vận hành')!;
    expect((outSched.getRow(5).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-09-10');
    expect(outSched.getRow(6).getCell(1).value).toBeNull(); // continuation row for 2026-09-10
    expect(outSched.getRow(5).getCell(14).formula).toContain('SUM(F5:F6)');
    expect((outSched.getRow(7).getCell(1).value as Date).toISOString().slice(0, 10)).toBe('2026-09-11');
    expect(outSched.getRow(7).getCell(14).value).toBe('SLOSE');

    const outSum = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    expect(outSum.rowCount).toBe(7); // rows 3..6 = 4 days, row 7 = Tổng cộng
    expect(String(outSum.getRow(7).getCell(1).value)).toBe('Tổng cộng');
    expect((outSum.getRow(7).getCell(11).value as { formula: string }).formula).toBe('SUM(K3:K6)');
  });

  it('isNonOperatingPayload detects missing revenue and zero-activity payloads accurately', () => {
    expect(isNonOperatingPayload(makePayload({ meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0 } }))).toBe(true);
    expect(isNonOperatingPayload(makePayload({ totalPassengers: 0, schedules: {}, meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 50000000 } }))).toBe(true);
    expect(isNonOperatingPayload(makePayload({ totalPassengers: 10, schedules: {}, meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 50000000 } }))).toBe(false);
    expect(isNonOperatingPayload(makePayload({ totalPassengers: 0, meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 50000000 } }))).toBe(false);
    // Split revenue with counterRevenue=0 is operating; explicit 0 split overrides stale counterRevenue; 00:00/00:00 schedule is not open
    expect(isNonOperatingPayload(makePayload({ meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0, mang1Revenue: 50000000 } }))).toBe(false);
    expect(isNonOperatingPayload(makePayload({ meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 50000000, mang1Revenue: 0, mang3Revenue: 0 } }))).toBe(true);
    expect(isNonOperatingPayload(makePayload({
      totalPassengers: 0,
      schedules: { 1: { openTime: '00:00', closeTime: '00:00', pausedMinutes: 0, pauseLogs: [] } },
      meta: { cableCarVisitors: 0, paidGateVisitors: 0, freeGateVisitors: 0, nightComboVisitors: 0, counterRevenue: 0, mang1Revenue: 50000000 },
    }))).toBe(true);
  });

  it('preserves Date formula result values (no ISO string / Invalid Date) in Thời gian vận hành after filterWorkbookByDateRange round-trip', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    reconcileClosedDaysWithoutCounterRevenue(wb, {
      fromDate: '2026-09-09',
      toDate: '2026-09-13',
      fillMissingDates: true,
    });
    filterWorkbookByDateRange(wb, '2026-09-09', '2026-09-13');

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;
    // Operating rows: 2026-09-09 (row 5), 2026-09-10 (row 6), 2026-09-13 (row 10)
    for (const r of [5, 6, 10]) {
      for (const col of [14, 27, 40]) {
        const val = wsSched.getRow(r).getCell(col).value as { formula?: string; result?: unknown };
        expect(val).toBeTypeOf('object');
        expect(val.formula).toBeTypeOf('string');
        expect(val.result).toBeInstanceOf(Date);
        expect(typeof val.result).not.toBe('string');
        expect(Number.isNaN((val.result as Date).getTime())).toBe(false);
      }
    }
  });

  it('maintains 3-sheet date parity for operating days missing from MA TRẬN GIỜ (2026-10-26, 2026-10-27, 2026-10-29) and repairs operating days missing from Thời gian vận hành', async () => {
    // 1. [2026-10-25, 2026-10-30] parity across all 3 sheets
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    reconcileClosedDaysWithoutCounterRevenue(wb, {
      fromDate: '2026-10-25',
      toDate: '2026-10-30',
      fillMissingDates: true,
    });
    filterWorkbookByDateRange(wb, '2026-10-25', '2026-10-30');

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const expectedDates = ['2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'];

    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;
    const matrixDates: string[] = [];
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      matrixDates.push((wsMatrix.getRow(r).getCell(1).value as Date).toISOString().slice(0, 10));
    }
    expect(matrixDates).toEqual(expectedDates);

    // Operating days 2026-10-26 (idx 1 -> start 15), 2026-10-27 (idx 2 -> start 26), 2026-10-29 (idx 4 -> start 48) are NOT SLOSE
    for (const startR of [15, 26, 48]) {
      expect(wsMatrix.getRow(startR + 10).getCell(5).value).not.toBe(CLOSED_CHUTE_MARKER);
      expect((wsMatrix.getRow(startR + 10).getCell(5).value as { formula?: string }).formula).toContain('SUM(');
      expect(getSolidFillArgb(wsMatrix.getRow(startR + 10).getCell(5))).toBe('FFE2E8F0');
    }
    // Closed day 2026-10-28 (idx 3 -> start 37) IS SLOSE
    expect(wsMatrix.getRow(37 + 10).getCell(5).value).toBe(CLOSED_CHUTE_MARKER);
    expect(getSolidFillArgb(wsMatrix.getRow(37 + 10).getCell(5))).toBe('FFFF0000');

    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const summaryDates: string[] = [];
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const v = wsSummary.getRow(r).getCell(1).value;
      if (String(v ?? '').trim() === 'Tổng cộng') break;
      summaryDates.push((v as Date).toISOString().slice(0, 10));
    }
    expect(summaryDates).toEqual(expectedDates);

    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;
    const schedDates: string[] = [];
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const v = wsSched.getRow(r).getCell(1).value;
      if (v instanceof Date) schedDates.push(v.toISOString().slice(0, 10));
    }
    expect(schedDates).toEqual(expectedDates);

    // 2. Repair operating day (2026-11-04) missing from Thời gian vận hành without marking SLOSE or overwriting Báo Cáo Tổng Hợp
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
    const wsSum2 = wb2.getWorksheet('Báo Cáo Tổng Hợp')!;
    const row1104Sum = findRowByDate(wsSum2, '2026-11-04', 3);
    const orig1104B = row1104Sum.getCell(2).value;
    const orig1104H = row1104Sum.getCell(8).value;
    const orig1104K = row1104Sum.getCell(11).value;

    const wsSched2 = wb2.getWorksheet('Thời gian vận hành')!;
    let rowIdx1104 = -1;
    for (let r = 5; r <= wsSched2.rowCount; r++) {
      const v = wsSched2.getRow(r).getCell(1).value;
      if (v instanceof Date && v.toISOString().slice(0, 10) === '2026-11-04') {
        rowIdx1104 = r;
        break;
      }
    }
    expect(rowIdx1104).toBeGreaterThan(4);
    wsSched2.spliceRows(rowIdx1104, 1);

    reconcileClosedDaysWithoutCounterRevenue(wb2, {
      fromDate: '2026-11-03',
      toDate: '2026-11-05',
      fillMissingDates: true,
    });
    filterWorkbookByDateRange(wb2, '2026-11-03', '2026-11-05');

    const buf2 = await wb2.xlsx.writeBuffer();
    const outWb2 = new ExcelJS.Workbook();
    await outWb2.xlsx.load(buf2);

    const outSched2 = outWb2.getWorksheet('Thời gian vận hành')!;
    const repairedDates: string[] = [];
    for (let r = 5; r <= outSched2.rowCount; r++) {
      const v = outSched2.getRow(r).getCell(1).value;
      if (v instanceof Date) repairedDates.push(v.toISOString().slice(0, 10));
    }
    expect(repairedDates).toEqual(['2026-11-03', '2026-11-04', '2026-11-05']);

    const repaired1104 = findRowByDate(outSched2, '2026-11-04');
    for (const col of [14, 27, 40]) {
      expect(repaired1104.getCell(col).value).not.toBe(CLOSED_CHUTE_MARKER);
      expect((repaired1104.getCell(col).value as { formula?: string }).formula).toContain('IF(');
      expect(getSolidFillArgb(repaired1104.getCell(col))).toBe('FFFFFDF0');
    }

    const outSum2 = outWb2.getWorksheet('Báo Cáo Tổng Hợp')!;
    const out1104Sum = findRowByDate(outSum2, '2026-11-04', 3);
    expect(out1104Sum.getCell(2).value).toBe(orig1104B);
    expect(out1104Sum.getCell(8).value).toBe(orig1104H);
    expect(out1104Sum.getCell(11).value).toEqual(orig1104K);
  });

  it('repairs operating day (2026-11-04) missing from Báo Cáo Tổng Hợp without marking SLOSE on any sheet and preserves matrix passenger count', { timeout: 15_000 }, async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp')!;
    let removedRow = -1;
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const v = wsSummary.getRow(r).getCell(1).value;
      if (String(v ?? '').trim() === 'Tổng cộng') break;
      if (v instanceof Date && v.toISOString().slice(0, 10) === '2026-11-04') {
        removedRow = r;
        break;
      }
    }
    expect(removedRow).toBeGreaterThan(2);
    wsSummary.spliceRows(removedRow, 1);

    reconcileClosedDaysWithoutCounterRevenue(wb, {
      fromDate: '2026-11-03',
      toDate: '2026-11-05',
      fillMissingDates: true,
    });

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    // 1. 3-sheet date parity across entire workbook (including 2026-11-03..2026-11-05)
    const outMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;
    const outSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const outSched = outWb.getWorksheet('Thời gian vận hành')!;

    const matrixDates = new Set<string>();
    for (let r = 4; r <= outMatrix.rowCount; r += 11) {
      const v = outMatrix.getRow(r).getCell(1).value;
      if (v instanceof Date) matrixDates.add(v.toISOString().slice(0, 10));
    }
    const summaryDates = new Set<string>();
    for (let r = 3; r <= outSummary.rowCount; r++) {
      const v = outSummary.getRow(r).getCell(1).value;
      if (String(v ?? '').trim() === 'Tổng cộng') break;
      if (v instanceof Date) summaryDates.add(v.toISOString().slice(0, 10));
    }
    const schedDates = new Set<string>();
    for (let r = 5; r <= outSched.rowCount; r++) {
      const v = outSched.getRow(r).getCell(1).value;
      if (v instanceof Date) schedDates.add(v.toISOString().slice(0, 10));
    }
    expect(Array.from(summaryDates).sort()).toEqual(Array.from(matrixDates).sort());
    expect(Array.from(schedDates).sort()).toEqual(Array.from(matrixDates).sort());
    expect(summaryDates.has('2026-11-03')).toBe(true);
    expect(summaryDates.has('2026-11-04')).toBe(true);
    expect(summaryDates.has('2026-11-05')).toBe(true);

    // 2. Báo Cáo Tổng Hợp row 2026-11-04 repaired with open K formula (FFECFDF5), B === 4351, NOT SLOSE
    const repairedSummaryRow = findRowByDate(outSummary, '2026-11-04', 3);
    expect(repairedSummaryRow.getCell(2).value).toBe(4351);
    const kVal = repairedSummaryRow.getCell(11).value as { formula?: string };
    expect(kVal).not.toBe(CLOSED_CHUTE_MARKER);
    expect(kVal).toBeTypeOf('object');
    expect(kVal.formula).toContain('IF(COUNT(');
    expect(getSolidFillArgb(repairedSummaryRow.getCell(11))).toBe('FFECFDF5');

    // 3. Thời gian vận hành 2026-11-04 retains open Date run-time formulas (FFFFFDF0), NOT SLOSE
    const sched1104 = findRowByDate(outSched, '2026-11-04', 5);
    for (const col of [14, 27, 40]) {
      const cell = sched1104.getCell(col);
      expect(cell.value).not.toBe(CLOSED_CHUTE_MARKER);
      expect(cell.formula).toBeTypeOf('string');
      expect(cell.result).toBeInstanceOf(Date);
      expect(Number.isNaN((cell.result as Date).getTime())).toBe(false);
      expect(getSolidFillArgb(cell)).toBe('FFFFFDF0');
    }

    // 4. MA TRẬN GIỜ 2026-11-04 retains open SUM formulas (FFE2E8F0), NOT SLOSE
    let matrixStart1104 = -1;
    for (let r = 4; r <= outMatrix.rowCount; r += 11) {
      const v = outMatrix.getRow(r).getCell(1).value;
      if (v instanceof Date && v.toISOString().slice(0, 10) === '2026-11-04') {
        matrixStart1104 = r;
        break;
      }
    }
    expect(matrixStart1104).toBeGreaterThan(3);
    for (const col of [5, 8, 11, 14, 17, 20]) {
      const cell = outMatrix.getRow(matrixStart1104 + 10).getCell(col);
      expect(cell.value).not.toBe(CLOSED_CHUTE_MARKER);
      expect((cell.value as { formula?: string }).formula).toContain('SUM(');
      expect(getSolidFillArgb(cell)).toBe('FFE2E8F0');
    }

    // 5. Zero formula errors across all 3 sheets
    const badTokens = new Set(['#VALUE!', '#REF!', '#NAME?', '#DIV/0!', '#N/A', '#NUM!', '#NULL!']);
    for (const ws of [outMatrix, outSummary, outSched]) {
      ws.eachRow({ includeEmpty: false }, (row, r) => {
        row.eachCell({ includeEmpty: false }, (cell, c) => {
          const v = cell.value;
          if (typeof v === 'string') {
            expect(badTokens.has(v), `${ws.name}!R${r}C${c}=${v}`).toBe(false);
          } else if (v && typeof v === 'object' && 'result' in v) {
            const res = (v as { result: unknown }).result;
            if (typeof res === 'string') {
              expect(badTokens.has(res), `${ws.name}!R${r}C${c}=${res}`).toBe(false);
            }
          }
        });
      });
    }
  });

  it('marks individual closed chutes as CLOSE (#FFFF0000) across all 3 sheets during reconcileClosedDaysWithoutCounterRevenue (e.g. Máng 2 on 2026-01-04 and 2026-10-29)', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    reconcileClosedDaysWithoutCounterRevenue(wb, {
      fromDate: '2026-01-01',
      toDate: '2026-11-06',
      fillMissingDates: true,
    });

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;
    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;

    for (const dateStr of ['2026-01-04', '2026-10-29', '2026-10-30']) {
      // 1. Thời gian vận hành: Máng 1 (col 14) & Máng 3 (col 40) open Date formulas; Máng 2 (col 27) = 'CLOSE' (#FFFF0000)
      const schedRow = findRowByDate(wsSched, dateStr, 5);
      expect(schedRow.getCell(14).result).toBeInstanceOf(Date);
      expect(getSolidFillArgb(schedRow.getCell(14))).toBe('FFFFFDF0');
      expect(schedRow.getCell(27).value).toBe(PER_CHUTE_CLOSED_MARKER);
      expect(getSolidFillArgb(schedRow.getCell(27))).toBe('FFFF0000');
      expect(schedRow.getCell(40).result).toBeInstanceOf(Date);
      expect(getSolidFillArgb(schedRow.getCell(40))).toBe('FFFFFDF0');

      // 2. Báo Cáo Tổng Hợp: Máng 2 (col 9) = 'CLOSE' (#FFFF0000); Máng 1 (col 8), Máng 3 (col 10) & Tổng (col 11) open
      const sumRow = findRowByDate(wsSummary, dateStr, 3);
      expect(typeof sumRow.getCell(8).value).toBe('number');
      expect(sumRow.getCell(9).value).toBe(PER_CHUTE_CLOSED_MARKER);
      expect(getSolidFillArgb(sumRow.getCell(9))).toBe('FFFF0000');
      expect(typeof sumRow.getCell(10).value).toBe('number');
      expect(sumRow.getCell(11).value).not.toBe(CLOSED_CHUTE_MARKER);
      expect(sumRow.getCell(11).value).not.toBe(PER_CHUTE_CLOSED_MARKER);

      // 3. MA TRẬN GIỜ: Tổng row has Máng 2 passenger cols (11, 14) = 'CLOSE' (#FFFF0000); Máng 1 (5, 8) & Máng 3 (17, 20) keep SUM formula
      let matrixStart = -1;
      for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
        const v = wsMatrix.getRow(r).getCell(1).value;
        if (v instanceof Date && v.toISOString().slice(0, 10) === dateStr) {
          matrixStart = r;
          break;
        }
      }
      expect(matrixStart).toBeGreaterThan(3);
      const mTotalRow = wsMatrix.getRow(matrixStart + 10);
      for (const c of [11, 14]) {
        expect(mTotalRow.getCell(c).value).toBe(PER_CHUTE_CLOSED_MARKER);
        expect(getSolidFillArgb(mTotalRow.getCell(c))).toBe('FFFF0000');
      }
      for (const c of [5, 8, 17, 20]) {
        expect((mTotalRow.getCell(c).value as { formula?: string }).formula).toContain('SUM(');
        expect(getSolidFillArgb(mTotalRow.getCell(c))).toBe('FFE2E8F0');
      }
    }
  });

  it('F5: writes explicit mang1Revenue/mang3Revenue to H/J, Col K SUM formula, and 0 for open Máng 2 across round-trip', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        totalPassengers: 300,
        meta: {
          cableCarVisitors: 900,
          paidGateVisitors: 250,
          freeGateVisitors: 50,
          nightComboVisitors: 0,
          counterRevenue: 0,
          mang1Revenue: 60000000,
          mang3Revenue: 40000000,
        },
        closed: true,
      }),
    );

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const sumRow = findRowByDate(wsSummary, '2026-11-10', 3);
    const r = sumRow.number;
    expect(sumRow.getCell(8).value).toBe(60000000);
    expect(sumRow.getCell(9).value).toBe(0);
    expect(getSolidFillArgb(sumRow.getCell(9))).not.toBe('FFFF0000');
    expect(sumRow.getCell(10).value).toBe(40000000);

    const kVal = sumRow.getCell(11).value as { formula?: string; result?: number };
    expect(kVal.formula).toBe(`IF(COUNT(H${r}:J${r})>0, SUM(H${r}:J${r}), "")`);
    expect(kVal.result).toBe(100000000);

    let totalRowIdx = -1;
    for (let rr = 3; rr <= wsSummary.rowCount; rr++) {
      if (String(wsSummary.getRow(rr).getCell(1).value ?? '').trim() === 'Tổng cộng') {
        totalRowIdx = rr;
        break;
      }
    }
    expect(totalRowIdx).toBeGreaterThan(r);
    const totRow = wsSummary.getRow(totalRowIdx);
    expect(String(totRow.getCell(1).value)).toBe('Tổng cộng');
    const totK = totRow.getCell(11).value as { formula?: string; result?: number };
    expect(totK.formula).toBe(`SUM(K3:K${totalRowIdx - 1})`);
    expect(totK.result).toBeGreaterThanOrEqual(100000000);
  });

  it('F5: equal-total re-split with explicit mang1Revenue/mang3Revenue updates H/J even when preserveHistorical is true', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    // 2026-01-01 starts with H=231,540,000, I=null (M2 ran 11:20..17:00), J=236,310,000, K=467,850,000
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-01-01',
        totalPassengers: 6012,
        meta: {
          cableCarVisitors: 13895,
          paidGateVisitors: 0,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 467850000,
          mang1Revenue: 200000000,
          mang3Revenue: 267850000,
        },
        schedules: {},
        closed: true,
      }),
      { preserveHistorical: true },
    );

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const row0101 = findRowByDate(wsSummary, '2026-01-01', 3);
    expect(row0101.getCell(8).value).toBe(200000000);
    expect(row0101.getCell(9).value).toBe(0);
    expect(row0101.getCell(10).value).toBe(267850000);
    const kVal = row0101.getCell(11).value as { formula?: string; result?: number };
    expect(kVal.formula).toBe('IF(COUNT(H3:J3)>0, SUM(H3:J3), "")');
    expect(kVal.result).toBe(467850000);
  });

  it('F5: enforces Col I 4-tier precedence (explicit >0, historical 2026-10-11, CLOSE when closed, 0 when open)', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    // Tier 1: explicit mang2Revenue > 0 wins even when M2 schedule is 00:00/00:00
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        totalPassengers: 200,
        meta: {
          cableCarVisitors: 500,
          paidGateVisitors: 200,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 100000000,
          mang1Revenue: 50000000,
          mang2Revenue: 15000000,
          mang3Revenue: 35000000,
        },
        schedules: {
          1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
          2: { openTime: '00:00', closeTime: '00:00', pausedMinutes: 0, pauseLogs: [] },
          3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
        },
        closed: true,
      }),
    );

    // Tier 2: 2026-10-11 preserves historical I=31,605,000 even though M2 has no hours
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-10-11',
        totalPassengers: 1742,
        meta: {
          cableCarVisitors: 0,
          paidGateVisitors: 0,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 199015000,
          mang1Revenue: 52330000,
          mang3Revenue: 115080000,
        },
        schedules: {},
        closed: true,
      }),
      { preserveHistorical: true },
    );

    // Tier 3: M1/M3 open, M2 closed, no historical M2 revenue -> I = 'CLOSE' (#FFFF0000)
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-11',
        totalPassengers: 150,
        meta: {
          cableCarVisitors: 400,
          paidGateVisitors: 150,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 90000000,
          mang1Revenue: 40000000,
          mang3Revenue: 50000000,
        },
        schedules: {
          1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
          2: { openTime: '', closeTime: '', pausedMinutes: 0, pauseLogs: [] },
          3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
        },
        closed: true,
      }),
    );

    const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const r10 = findRowByDate(wsSummary, '2026-11-10', 3);
    expect(r10.getCell(9).value).toBe(15000000);
    expect((r10.getCell(11).value as { result?: number }).result).toBe(100000000);

    const r1011 = findRowByDate(wsSummary, '2026-10-11', 3);
    expect(r1011.getCell(8).value).toBe(52330000);
    expect(r1011.getCell(9).value).toBe(31605000);
    expect(r1011.getCell(10).value).toBe(115080000);
    expect((r1011.getCell(11).value as { result?: number }).result).toBe(199015000);

    const r11 = findRowByDate(wsSummary, '2026-11-11', 3);
    expect(r11.getCell(8).value).toBe(40000000);
    expect(r11.getCell(9).value).toBe(PER_CHUTE_CLOSED_MARKER);
    expect(getSolidFillArgb(r11.getCell(9))).toBe('FFFF0000');
    expect(r11.getCell(10).value).toBe(50000000);
    expect((r11.getCell(11).value as { result?: number }).result).toBe(90000000);

    // Transitioning 2026-11-11 from operating (with CLOSE red fill on Col I) to non-operating clears stale red fill on H/I/J
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-11',
        totalPassengers: 0,
        meta: {
          cableCarVisitors: 0,
          paidGateVisitors: 0,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 0,
          mang1Revenue: 0,
          mang3Revenue: 0,
        },
        closed: false,
      }),
    );
    expect(r11.getCell(8).value).toBeNull();
    expect(r11.getCell(9).value).toBeNull();
    expect(getSolidFillArgb(r11.getCell(9))).not.toBe('FFFF0000');
    expect(r11.getCell(10).value).toBeNull();
    expect(r11.getCell(11).value).toBe(CLOSED_CHUTE_MARKER);
    expect(getSolidFillArgb(r11.getCell(11))).toBe('FFFF0000');
  });

  it('F5: does NOT fabricate passenger-ratio H/I/J splits on legacy unsplit payloads, and keeps closed M1/M3 CLOSE', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    const m = emptyMatrix();
    m['0830'].line1 = { single: 100, double: 50, rides: 150, passengers: 200 };
    m['0830'].line5 = { single: 150, double: 75, rides: 225, passengers: 300 };

    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        matrix: m,
        totalPassengers: 500,
        meta: {
          cableCarVisitors: 1000,
          paidGateVisitors: 450,
          freeGateVisitors: 50,
          nightComboVisitors: 0,
          counterRevenue: 100000000,
        },
        closed: true,
      }),
    );

    const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const r10 = findRowByDate(wsSummary, '2026-11-10', 3);
    expect(r10.getCell(8).value).toBeNull();
    expect(r10.getCell(9).value).toBe(0);
    expect(r10.getCell(10).value).toBeNull();
    expect(r10.getCell(11).value).toBe(100000000);

    // Explicit split with closed Máng 1 (00:00/00:00, mang1Revenue=0, mang3Revenue=80M) -> H='CLOSE', I=0, J=80M, K.result=80M
    upsertDayIntoExcelWorkbook(
      wb,
      makePayload({
        date: '2026-11-10',
        totalPassengers: 300,
        meta: {
          cableCarVisitors: 900,
          paidGateVisitors: 250,
          freeGateVisitors: 50,
          nightComboVisitors: 0,
          counterRevenue: 0,
          mang1Revenue: 0,
          mang3Revenue: 80000000,
        },
        schedules: {
          1: { openTime: '00:00', closeTime: '00:00', pausedMinutes: 0, pauseLogs: [] },
          2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
          3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
        },
        closed: true,
      }),
    );
    expect(r10.getCell(8).value).toBe(PER_CHUTE_CLOSED_MARKER);
    expect(getSolidFillArgb(r10.getCell(8))).toBe('FFFF0000');
    expect(r10.getCell(9).value).toBe(0);
    expect(r10.getCell(10).value).toBe(80000000);
    expect((r10.getCell(11).value as { result?: number }).result).toBe(80000000);
  });

  it('F5: reconcileClosedDaysWithoutCounterRevenue preserves 2026-10-11 Máng 2 (31,605,000), normalizes open M2 null->0, preserves unsplit K, and recomputes Tổng cộng', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    reconcileClosedDaysWithoutCounterRevenue(wb, {
      fromDate: '2026-01-01',
      toDate: '2026-11-06',
      fillMissingDates: true,
    });

    const buf = await wb.xlsx.writeBuffer();
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(buf);

    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;

    // 2026-10-11 must preserve historical Máng 2 revenue (31,605,000) even without Máng 2 hours
    const r1011 = findRowByDate(wsSummary, '2026-10-11', 3);
    expect(r1011.getCell(8).value).toBe(52330000);
    expect(r1011.getCell(9).value).toBe(31605000);
    expect(r1011.getCell(10).value).toBe(115080000);
    expect((r1011.getCell(11).value as { result?: number }).result).toBe(199015000);

    // Open-M2 operating rows normalize I=null to 0 without overwriting static K or H/J
    for (const d of ['2026-01-01', '2026-11-03']) {
      const row = findRowByDate(wsSummary, d, 3);
      expect(row.getCell(9).value).toBe(0);
      expect(getSolidFillArgb(row.getCell(9))).not.toBe('FFFF0000');
    }
    const r1104 = findRowByDate(wsSummary, '2026-11-04', 3);
    expect(r1104.getCell(8).value).toBeNull();
    expect(r1104.getCell(9).value).toBe(0);
    expect(r1104.getCell(10).value).toBeNull();
    expect(r1104.getCell(11).value).toBe(279220000);

    const r1105 = findRowByDate(wsSummary, '2026-11-05', 3);
    expect(r1105.getCell(8).value).toBeNull();
    expect(r1105.getCell(9).value).toBe(0);
    expect(r1105.getCell(10).value).toBeNull();
    expect(r1105.getCell(11).value).toBe(313745000);

    // Tổng cộng matches sum of all Col K values
    let totalRowIdx = -1;
    let sumK = 0;
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      const v1 = wsSummary.getRow(r).getCell(1).value;
      if (String(v1 ?? '').trim() === 'Tổng cộng') {
        totalRowIdx = r;
        break;
      }
      const k = wsSummary.getRow(r).getCell(11).value;
      if (typeof k === 'number') sumK += k;
      else if (k && typeof k === 'object' && 'result' in k && typeof k.result === 'number') sumK += k.result;
    }
    expect(totalRowIdx).toBeGreaterThan(3);
    const totK = wsSummary.getRow(totalRowIdx).getCell(11).value as { formula?: string; result?: number };
    expect(totK.formula).toBe(`SUM(K3:K${totalRowIdx - 1})`);
    expect(totK.result).toBe(sumK);
  });
});
