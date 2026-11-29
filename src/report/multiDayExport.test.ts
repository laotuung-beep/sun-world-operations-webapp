import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { fetchAllEnteredDays } from './api';
import { upsertDayIntoExcelWorkbook, type DaySyncPayload } from './driveWorkbook';
import { emptyMatrix } from './compute';

describe('fetchAllEnteredDays', () => {
  it('returns sorted DaySyncPayloads including baseline dates (06/11, 07/11, 09/11)', async () => {
    const livePayload: DaySyncPayload = {
      date: '2026-11-09',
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
    };

    const days = await fetchAllEnteredDays(livePayload);
    expect(days.length).toBeGreaterThanOrEqual(3);

    const dates = days.map((d) => d.date);
    expect(dates).toContain('2026-11-06');
    expect(dates).toContain('2026-11-07');
    expect(dates).toContain('2026-11-09');

    // Verify chronological order
    for (let i = 1; i < dates.length; i++) {
      expect(dates[i]! >= dates[i - 1]!).toBe(true);
    }

    // Verify 07/11/2026 has expected 5,755 passengers
    const d07 = days.find((d) => d.date === '2026-11-07');
    expect(d07).toBeDefined();
    expect(d07!.totalPassengers).toBe(5755);

    // Verify 06/11/2026 has expected 1,847 passengers
    const d06 = days.find((d) => d.date === '2026-11-06');
    expect(d06).toBeDefined();
    expect(d06!.totalPassengers).toBe(1847);
  });
});

describe('Multi-Day Excel Export Integration with public template', () => {
  it('populates all 3 sheets for 06/11, 07/11, 09/11 with zero gap and correct formulas', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    const livePayload: DaySyncPayload = {
      date: '2026-11-09',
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
    };

    const allDays = await fetchAllEnteredDays(livePayload);
    const sorted = [...allDays].sort((a, b) => a.date.localeCompare(b.date));

    for (const p of sorted) {
      upsertDayIntoExcelWorkbook(wb, p);
    }

    // 1. Check Sheet 'Thời gian vận hành'
    const wsSched = wb.getWorksheet('Thời gian vận hành');
    expect(wsSched).toBeDefined();

    const toDateStr = (val: unknown): string => {
      if (!val) return '';
      if (val instanceof Date) return val.toISOString().slice(0, 10);
      if (typeof val === 'string') return val.slice(0, 10);
      return '';
    };

    const findRow = (ws: ExcelJS.Worksheet, dateStr: string, startRow = 3): ExcelJS.Row => {
      for (let r = startRow; r <= ws.rowCount; r++) {
        if (toDateStr(ws.getRow(r).getCell(1).value) === dateStr) return ws.getRow(r);
      }
      throw new Error(`Date ${dateStr} not found in ${ws.name}`);
    };

    // Baseline row 325 is 2026-11-06
    expect(toDateStr(wsSched!.getRow(325).getCell(1).value)).toBe('2026-11-06');

    // Row 326 must be contiguous: 2026-11-07 (NO 675 blank row gap to 1001!)
    expect(toDateStr(wsSched!.getRow(326).getCell(1).value)).toBe('2026-11-07');

    // 2026-11-09 must exist in chronological order
    const sched09 = findRow(wsSched!, '2026-11-09', 5);
    expect(sched09.number).toBeGreaterThanOrEqual(327);

    // Row 1001 must NOT be used for new dates
    expect(toDateStr(wsSched!.getRow(1001).getCell(1).value)).not.toBe('2026-11-09');

    // 2. Check Sheet 'Báo Cáo Tổng Hợp'
    const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp');
    expect(wsSummary).toBeDefined();

    // Find 2026-11-06
    const row312 = findRow(wsSummary!, '2026-11-06');
    expect(row312.getCell(2).value).toBe(1847);
    // Revenue columns 8, 9, 10, 11 for legacy unsplit payloads: do NOT fabricate H/J splits; I=0 when Máng 2 open, K=counterRevenue
    expect(row312.getCell(11).value).toBe(122290000);
    expect(row312.getCell(8).value).toBeNull();
    expect(row312.getCell(9).value).toBe(0);
    expect(row312.getCell(10).value).toBeNull();

    // Find 2026-11-07
    const row313 = findRow(wsSummary!, '2026-11-07');
    expect(row313.getCell(2).value).toBe(5755);
    expect(row313.getCell(11).value).toBe(388850000);
    expect(row313.getCell(8).value).toBeNull();
    expect(row313.getCell(9).value).toBe(0);
    expect(row313.getCell(10).value).toBeNull();

    // Find 2026-11-09
    const row09 = findRow(wsSummary!, '2026-11-09');
    expect(row09.getCell(2).value).toBe(0);

    // Find single Tổng cộng row
    let totalRowIdx = -1;
    for (let r = 3; r <= wsSummary!.rowCount; r++) {
      if (String(wsSummary!.getRow(r).getCell(1).value ?? '').trim() === 'Tổng cộng') {
        totalRowIdx = r;
        break;
      }
    }
    expect(totalRowIdx).toBeGreaterThan(row09.number);
    const totRow = wsSummary!.getRow(totalRowIdx);

    // SUM formula must encompass all rows up to totalRowIdx - 1
    const fTot = totRow.getCell(2).value as { formula?: string; result?: number };
    expect(fTot.formula).toBe(`SUM(B3:B${totalRowIdx - 1})`);
    expect(fTot.result).toBeGreaterThan(1925034);

    // 3. Check Sheet 'MA TRẬN GIỜ'
    const wsMatrix = wb.getWorksheet('MA TRẬN GIỜ');
    expect(wsMatrix).toBeDefined();

    // Verify 09/11/2026 (non-operating: counterRevenue=0) has null slot inputs and SLOSE (FFFF0000) on Tổng passenger cols
    let found09 = false;
    for (let r = 4; r <= wsMatrix!.rowCount; r += 11) {
      const d = toDateStr(wsMatrix!.getRow(r).getCell(1).value);
      if (d === '2026-11-09') {
        found09 = true;
        const opRow = wsMatrix!.getRow(r); // slot 08:30
        expect(opRow.getCell(3).value).toBeNull(); // single
        expect(opRow.getCell(4).value).toBeNull(); // double
        expect(opRow.getCell(5).result).toBe(''); // IF(COUNT(...)>0, ..., "") evaluates safely to ""

        // Check Total row of this block (r + 10)
        const sumRow = wsMatrix!.getRow(r + 10);
        expect(sumRow.getCell(2).value).toBe('Tổng');
        for (const col of [5, 8, 11, 14, 17, 20]) {
          expect(sumRow.getCell(col).value).toBe('SLOSE');
          expect((sumRow.getCell(col).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
        }
        break;
      }
    }
    expect(found09).toBe(true);
  });

  it('populates explicit mang1Revenue/mang3Revenue, Col I (0 vs CLOSE), and Col K formulas across multi-day split payloads', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');

    const splitPayloads: DaySyncPayload[] = [
      {
        date: '2026-11-07',
        matrix: emptyMatrix(),
        totalPassengers: 5755,
        meta: {
          cableCarVisitors: 8000,
          paidGateVisitors: 5000,
          freeGateVisitors: 755,
          nightComboVisitors: 0,
          counterRevenue: 388850000,
          mang1Revenue: 200000000,
          mang3Revenue: 188850000,
        },
        schedules: {
          1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
          2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
          3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
        },
        closed: true,
      },
      {
        date: '2026-11-10',
        matrix: emptyMatrix(),
        totalPassengers: 1400,
        meta: {
          cableCarVisitors: 3000,
          paidGateVisitors: 1200,
          freeGateVisitors: 200,
          nightComboVisitors: 0,
          counterRevenue: 0,
          mang1Revenue: 60000000,
          mang3Revenue: 40000000,
        },
        schedules: {
          1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
          2: { openTime: '00:00', closeTime: '00:00', pausedMinutes: 0, pauseLogs: [] },
          3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
        },
        closed: true,
      },
    ];

    for (const p of splitPayloads) {
      upsertDayIntoExcelWorkbook(wb, p, { preserveHistorical: true });
    }

    const wsSummary = wb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const findSummaryRow = (dateStr: string): ExcelJS.Row => {
      for (let r = 3; r <= wsSummary.rowCount; r++) {
        const v = wsSummary.getRow(r).getCell(1).value;
        if (v instanceof Date && v.toISOString().slice(0, 10) === dateStr) return wsSummary.getRow(r);
      }
      throw new Error(`Date ${dateStr} not found`);
    };

    const row07 = findSummaryRow('2026-11-07');
    expect(row07.getCell(8).value).toBe(200000000);
    expect(row07.getCell(9).value).toBe(0);
    expect(row07.getCell(10).value).toBe(188850000);
    expect((row07.getCell(11).value as { formula?: string; result?: number }).formula).toBe(`IF(COUNT(H${row07.number}:J${row07.number})>0, SUM(H${row07.number}:J${row07.number}), "")`);
    expect((row07.getCell(11).value as { result?: number }).result).toBe(388850000);

    const row10 = findSummaryRow('2026-11-10');
    expect(row10.getCell(8).value).toBe(60000000);
    expect(row10.getCell(9).value).toBe('CLOSE');
    expect(row10.getCell(10).value).toBe(40000000);
    expect((row10.getCell(11).value as { formula?: string; result?: number }).formula).toBe(`IF(COUNT(H${row10.number}:J${row10.number})>0, SUM(H${row10.number}:J${row10.number}), "")`);
    expect((row10.getCell(11).value as { result?: number }).result).toBe(100000000);

    let totalRowIdx = -1;
    for (let r = 3; r <= wsSummary.rowCount; r++) {
      if (String(wsSummary.getRow(r).getCell(1).value ?? '').trim() === 'Tổng cộng') {
        totalRowIdx = r;
        break;
      }
    }
    expect(totalRowIdx).toBeGreaterThan(row10.number);
    const totRow = wsSummary.getRow(totalRowIdx);
    expect(String(totRow.getCell(1).value).trim()).toBe('Tổng cộng');
    const totK = totRow.getCell(11).value as { formula?: string; result?: number };
    expect(totK.formula).toBe(`SUM(K3:K${totalRowIdx - 1})`);
    expect(totK.result).toBeGreaterThan(488850000);
  });
});
