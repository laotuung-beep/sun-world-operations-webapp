import { afterEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { EMPTY_META, emptyMatrix, reportMetrics, type Schedules } from './compute';
import { exportExcel } from './exporters';
import type { DaySyncPayload } from './driveWorkbook';

describe('exportExcel integration (R1 & R2)', () => {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  function setupBlobCapture() {
    let capturedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:mock-url';
    });
    URL.revokeObjectURL = vi.fn();
    globalThis.document = {
      createElement: vi.fn(() => ({
        href: '',
        download: '',
        click: vi.fn(),
      })),
    } as unknown as Document;
    return () => capturedBlob;
  }

  it('multi-day exportExcel reconciles historical & closed rows as SLOSE while keeping revenue days open', async () => {
    const templateWb = new ExcelJS.Workbook();
    await templateWb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
    const templateBuf = await templateWb.xlsx.writeBuffer();

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => templateBuf,
    })) as unknown as typeof fetch;

    const getBlob = setupBlobCapture();

    const m = emptyMatrix();
    const openSchedules: Schedules = {
      1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
    };
    const allDaysPayloads: DaySyncPayload[] = [
      {
        date: '2026-11-06',
        matrix: m,
        totalPassengers: 1847,
        meta: { ...EMPTY_META, counterRevenue: 122290000 },
        schedules: openSchedules,
        closed: true,
      },
      {
        date: '2026-11-07',
        matrix: m,
        totalPassengers: 5755,
        meta: { ...EMPTY_META, counterRevenue: 388850000 },
        schedules: openSchedules,
        closed: true,
      },
      {
        date: '2026-11-09',
        matrix: m,
        totalPassengers: 0,
        meta: { ...EMPTY_META, counterRevenue: 0 },
        schedules: openSchedules,
        closed: false,
      },
    ];

    const metrics = reportMetrics(m, EMPTY_META, openSchedules);
    await exportExcel({
      date: '2026-11-09',
      matrix: m,
      metrics,
      meta: EMPTY_META,
      schedules: openSchedules,
      entries: [],
      closed: false,
      allDaysPayloads,
    });

    const blob = getBlob();
    expect(blob).not.toBeNull();

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(await blob!.arrayBuffer());
    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;

    // 2026-11-06 (row 325) and 2026-11-07 (row 326) remain open formulas with isolated cream style & hh:mm format
    for (const r of [325, 326]) {
      for (const col of [14, 27, 40]) {
        const cell = wsSched.getRow(r).getCell(col);
        expect(cell.value).not.toBe('SLOSE');
        expect((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFFFDF0');
        expect(cell.font?.bold).toBe(true);
        expect(cell.font?.italic).not.toBe(true);
        expect(cell.numFmt).toBe('hh:mm');
      }
    }

    // 2026-01-01 (row 5) retains its original open cream style & hh:mm format
    for (const col of [14, 27, 40]) {
      const cell = wsSched.getRow(5).getCell(col);
      expect(cell.value).not.toBe('SLOSE');
      expect((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFFFDF0');
      expect(cell.font?.bold).toBe(true);
      expect(cell.font?.italic).not.toBe(true);
      expect(cell.numFmt).toBe('hh:mm');
    }

    // Scan every date row 5..wsSched.rowCount cols 14, 27, 40: 0 open cells may have red #FFFF0000 fill
    let openWithRedFill = 0;
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const row = wsSched.getRow(r);
      const v1 = row.getCell(1).value;
      if (!v1) continue;
      for (const col of [14, 27, 40]) {
        const cell = row.getCell(col);
        const isClosed = cell.value === 'SLOSE';
        const fillArgb = (cell.fill as ExcelJS.FillPattern)?.fgColor?.argb;
        if (!isClosed && fillArgb === 'FFFF0000') {
          openWithRedFill++;
        }
      }
    }
    expect(openWithRedFill).toBe(0);

    // 2026-11-09 (row 327) and historical template rows without counter revenue (e.g. 2026-09-11 row 261) are SLOSE
    for (const r of [261, 327]) {
      for (const col of [14, 27, 40]) {
        const cell = wsSched.getRow(r).getCell(col);
        expect(cell.value).toBe('SLOSE');
        expect((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
      }
    }

    // Báo Cáo Tổng Hợp must contain exactly 1 'Tổng cộng' row (not duplicated at row 1000+)
    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const totalRows: number[] = [];
    for (let r = 1; r <= wsSummary.rowCount; r++) {
      if (String(wsSummary.getRow(r).getCell(1).value ?? '').trim() === 'Tổng cộng') {
        totalRows.push(r);
      }
    }
    expect(totalRows).toHaveLength(1);
    const totalRowIdx = totalRows[0]!;
    expect(totalRowIdx).toBeLessThan(1000);

    let expectedCol11Sum = 0;
    for (let r = 3; r < totalRowIdx; r++) {
      const v = wsSummary.getRow(r).getCell(11).value;
      if (typeof v === 'number') expectedCol11Sum += v;
      else if (v && typeof v === 'object' && 'result' in v && typeof v.result === 'number') expectedCol11Sum += v.result;
    }
    const totCol11 = wsSummary.getRow(totalRowIdx).getCell(11).value as { formula: string; result: number };
    expect(totCol11.formula).toBe(`SUM(K3:K${totalRowIdx - 1})`);
    expect(totCol11.result).toBe(expectedCol11Sum);
  });

  it('fallback 2-sheet export uses sumPauseRecordsMinutes and marks SLOSE when counterRevenue is 0', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false })) as unknown as typeof fetch;
    const getBlob = setupBlobCapture();

    const m = emptyMatrix();
    const schedules: Schedules = {
      1: {
        openTime: '08:30',
        closeTime: '17:00',
        pausedMinutes: 99, // ignored because pauseLogs is present
        pauseLogs: [
          { id: '1', category: 'maintenance', lineScope: 'line1', startTime: '09:00', endTime: '09:30', durationMinutes: 30, note: '' },
        ],
      },
      2: {
        openTime: '08:30',
        closeTime: '17:00',
        pausedMinutes: 45, // used because pauseLogs is undefined
      },
      3: {
        openTime: '08:30',
        closeTime: '19:00',
        pausedMinutes: 30,
        pauseLogs: [
          { id: '2', category: 'rain', startTime: '14:00', endTime: '14:30', durationMinutes: 30, note: '' },
        ],
      },
    };
    const metrics = reportMetrics(m, EMPTY_META, schedules);

    await exportExcel({
      date: '2026-11-10',
      matrix: m,
      metrics,
      meta: EMPTY_META, // counterRevenue: 0
      schedules,
      entries: [],
      closed: false,
    });

    const blob = getBlob();
    expect(blob).not.toBeNull();

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(await blob!.arrayBuffer());
    const ws = outWb.getWorksheet('Báo cáo')!;

    // Header row is row 14; mang 1..3 rows are rows 15, 16, 17
    expect(ws.getRow(15).getCell(8).value).toBe(0); // 1-line pause does not count toward coaster downtime
    expect(ws.getRow(16).getCell(8).value).toBe(45); // legacy pausedMinutes fallback
    expect(ws.getRow(17).getCell(8).value).toBe(30); // rain counted

    for (const r of [15, 16, 17]) {
      const cell = ws.getRow(r).getCell(9);
      expect(cell.value).toBe('SLOSE');
      expect((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
    }
  });
});
