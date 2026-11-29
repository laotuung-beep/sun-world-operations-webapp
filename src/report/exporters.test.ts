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
        const isClosed = cell.value === 'SLOSE' || cell.value === 'CLOSE';
        const fillArgb = (cell.fill as ExcelJS.FillPattern)?.fgColor?.argb;
        if (!isClosed && fillArgb === 'FFFF0000') {
          openWithRedFill++;
        }
      }
    }
    expect(openWithRedFill).toBe(0);

    // 2026-11-09 and historical template rows without counter revenue (e.g. 2026-09-11) are SLOSE
    const findSchedByDate = (dateStr: string) => {
      for (let r = 5; r <= wsSched.rowCount; r++) {
        const v = wsSched.getRow(r).getCell(1).value;
        if (v instanceof Date && v.toISOString().slice(0, 10) === dateStr) return wsSched.getRow(r);
      }
      throw new Error(`Date ${dateStr} not found in Thời gian vận hành`);
    };
    for (const dateStr of ['2026-09-11', '2026-11-09']) {
      const sRow = findSchedByDate(dateStr);
      for (const col of [14, 27, 40]) {
        const cell = sRow.getCell(col);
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

  it('R2 & R3: filtered [A, B] export prunes out-of-range rows, fills gap days as SLOSE on all 3 sheets, recomputes Tổng cộng, and has zero formula errors', async () => {
    const templateWb = new ExcelJS.Workbook();
    await templateWb.xlsx.readFile('public/Bao_Cao_van_hanh_Mang_Truot.xlsx');
    const templateBuf = await templateWb.xlsx.writeBuffer();

    let downloadedName = '';
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => templateBuf,
    })) as unknown as typeof fetch;

    let capturedBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:mock-url';
    });
    URL.revokeObjectURL = vi.fn();
    globalThis.document = {
      createElement: vi.fn(() => {
        const el = {
          href: '',
          download: '',
          click: vi.fn(() => {
            downloadedName = el.download;
          }),
        };
        return el;
      }),
    } as unknown as Document;

    const m = emptyMatrix();
    m['0830'].line1 = { single: 50, double: 10, rides: 60, passengers: 70 };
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
        meta: { ...EMPTY_META, cableCarVisitors: 5200, counterRevenue: 122290000 },
        schedules: openSchedules,
        closed: true,
      },
      {
        date: '2026-11-07',
        matrix: m,
        totalPassengers: 70,
        meta: { ...EMPTY_META, cableCarVisitors: 400, counterRevenue: 50000000 },
        schedules: openSchedules,
        closed: true,
      },
      // 2026-11-08 intentionally omitted (missing calendar gap day!)
      // 2026-11-09 intentionally omitted (missing calendar gap day!)
    ];

    const metrics = reportMetrics(m, EMPTY_META, openSchedules);
    const res = await exportExcel({
      date: '2026-11-07',
      matrix: m,
      metrics,
      meta: EMPTY_META,
      schedules: openSchedules,
      entries: [],
      closed: true,
      allDaysPayloads,
      dateRange: { fromDate: '2026-11-05', toDate: '2026-11-09' },
      fullExport: false,
    });

    expect(res.fileName).toBe('Bao_Cao_van_hanh_Mang_Truot_2026-11-05_den_2026-11-09.xlsx');
    expect(downloadedName).toBe(res.fileName);
    expect(capturedBlob).not.toBeNull();

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(await capturedBlob!.arrayBuffer());

    // Zero formula errors (#VALUE!, #REF!, #NAME?, #DIV/0!) anywhere in workbook
    const badTokens = new Set(['#VALUE!', '#REF!', '#NAME?', '#DIV/0!', '#N/A', '#NUM!']);
    outWb.eachSheet((ws) => {
      ws.eachRow({ includeEmpty: false }, (row, r) => {
        row.eachCell({ includeEmpty: false }, (cell, c) => {
          const v = cell.value;
          if (typeof v === 'string') expect(badTokens.has(v), `${ws.name}!R${r}C${c}=${v}`).toBe(false);
          if (v && typeof v === 'object' && 'result' in v) {
            const resVal = (v as { result: unknown }).result;
            if (typeof resVal === 'string') expect(badTokens.has(resVal), `${ws.name}!R${r}C${c}=${resVal}`).toBe(false);
          }
        });
      });
    });

    const expectedDates = ['2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09'];

    // 1. MA TRẬN GIỜ: exactly 5 blocks (rows 4..58)
    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;
    const matrixDates: string[] = [];
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      matrixDates.push((wsMatrix.getRow(r).getCell(1).value as Date).toISOString().slice(0, 10));
    }
    expect(matrixDates).toEqual(expectedDates);
    // 2026-11-09 (block 5, start=48) is SLOSE on Tổng row while 2026-11-08 (block 4, start=37) is preserved operating day
    for (const c of [5, 8, 11, 14, 17, 20]) {
      expect(wsMatrix.getRow(48 + 10).getCell(c).value).toBe('SLOSE');
      expect((wsMatrix.getRow(48 + 10).getCell(c).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
    }

    // 2. Báo Cáo Tổng Hợp: rows 3..7 (5 days), row 8 = Tổng cộng, no ghost rows
    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    expect(wsSummary.rowCount).toBe(8);
    const sumDates: string[] = [];
    for (let r = 3; r <= 7; r++) {
      sumDates.push((wsSummary.getRow(r).getCell(1).value as Date).toISOString().slice(0, 10));
    }
    expect(sumDates).toEqual(expectedDates);
    expect(wsSummary.getRow(3).getCell(11).value).toBe(313745000); // 2026-11-05 preserved
    expect(wsSummary.getRow(6).getCell(11).value).toBe(345925000); // 2026-11-08 preserved operating day
    expect(wsSummary.getRow(7).getCell(11).value).toBe('SLOSE'); // 2026-11-09
    expect(String(wsSummary.getRow(8).getCell(1).value)).toBe('Tổng cộng');
    const totK = wsSummary.getRow(8).getCell(11).value as { formula: string; result: number };
    expect(totK.formula).toBe('SUM(K3:K7)');
    expect(totK.result).toBe(313745000 + 122290000 + 50000000 + 345925000);

    // 3. Thời gian vận hành: rows 5..9 (5 days), no ghost rows
    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;
    expect(wsSched.rowCount).toBe(9);
    const schedDates: string[] = [];
    for (let r = 5; r <= 9; r++) {
      schedDates.push((wsSched.getRow(r).getCell(1).value as Date).toISOString().slice(0, 10));
    }
    expect(schedDates).toEqual(expectedDates);
    for (const col of [14, 27, 40]) {
      expect(wsSched.getRow(9).getCell(col).value).toBe('SLOSE');
      expect((wsSched.getRow(9).getCell(col).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
    }
  });

  it('R2 & R3: fullExport preserves all historical dates/H-I-J-K/pauses and fills calendar gaps with SLOSE on all 3 sheets', { timeout: 15_000 }, async () => {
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

    const res = await exportExcel({
      date: '2026-11-09',
      matrix: m,
      metrics: reportMetrics(m, EMPTY_META, openSchedules),
      meta: EMPTY_META,
      schedules: openSchedules,
      entries: [],
      closed: false,
      allDaysPayloads: [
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
      ],
      fullExport: true,
    });

    expect(res.fileName).toBe('Bao_Cao_van_hanh_Mang_Truot.xlsx');
    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(await getBlob()!.arrayBuffer());

    // Historical 2026-01-01 preserved
    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    expect(wsSummary.getRow(3).getCell(8).value).toBe(231540000);
    expect(wsSummary.getRow(3).getCell(10).value).toBe(236310000);

    // Calendar gap 2026-11-09 auto-filled as SLOSE on Báo Cáo Tổng Hợp, Thời gian vận hành, and MA TRẬN GIỜ
    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;
    let found09Sched = false;
    for (let r = 5; r <= wsSched.rowCount; r++) {
      const v = wsSched.getRow(r).getCell(1).value;
      if (v instanceof Date && v.toISOString().slice(0, 10) === '2026-11-09') {
        found09Sched = true;
        expect(wsSched.getRow(r).getCell(14).value).toBe('SLOSE');
        expect((wsSched.getRow(r).getCell(14).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
      }
    }
    expect(found09Sched).toBe(true);

    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;
    let found09Matrix = false;
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      const v = wsMatrix.getRow(r).getCell(1).value;
      if (v instanceof Date && v.toISOString().slice(0, 10) === '2026-11-09') {
        found09Matrix = true;
        expect(wsMatrix.getRow(r + 10).getCell(5).value).toBe('SLOSE');
      }
    }
    expect(found09Matrix).toBe(true);
  });

  it('exportExcel [2026-10-25, 2026-10-30] guarantees 3-sheet date parity including 2026-10-26, 2026-10-27, 2026-10-29', async () => {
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

    await exportExcel({
      date: '2026-10-30',
      matrix: m,
      metrics: reportMetrics(m, EMPTY_META, openSchedules),
      meta: EMPTY_META,
      schedules: openSchedules,
      entries: [],
      closed: false,
      dateRange: { fromDate: '2026-10-25', toDate: '2026-10-30' },
      fullExport: false,
    });

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(await getBlob()!.arrayBuffer());

    const expectedDates = ['2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'];

    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;
    const matrixDates: string[] = [];
    for (let r = 4; r <= wsMatrix.rowCount; r += 11) {
      matrixDates.push((wsMatrix.getRow(r).getCell(1).value as Date).toISOString().slice(0, 10));
    }
    expect(matrixDates).toEqual(expectedDates);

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

    // 2026-10-29 & 2026-10-30 have Máng 1 & 3 open, Máng 2 closed -> marked 'CLOSE' across all 3 sheets
    expect(wsSched.getRow(9).getCell(27).value).toBe('CLOSE');
    expect((wsSched.getRow(9).getCell(27).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
    expect(wsSummary.getRow(7).getCell(9).value).toBe('CLOSE');
    expect((wsSummary.getRow(7).getCell(9).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
    expect(wsMatrix.getRow(48 + 10).getCell(11).value).toBe('CLOSE');
    expect(wsMatrix.getRow(48 + 10).getCell(14).value).toBe('CLOSE');
  });

  it('fallback 2-sheet export uses resolveTotalRevenue when mang1Revenue/mang3Revenue are provided with counterRevenue 0', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false })) as unknown as typeof fetch;
    const getBlob = setupBlobCapture();

    const m = emptyMatrix();
    const schedules: Schedules = {
      1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
    };
    const splitMeta = {
      ...EMPTY_META,
      counterRevenue: 0,
      mang1Revenue: 60_000_000,
      mang3Revenue: 40_000_000,
    };
    const metrics = reportMetrics(m, splitMeta, schedules);

    await exportExcel({
      date: '2026-11-10',
      matrix: m,
      metrics,
      meta: splitMeta,
      schedules,
      entries: [],
      closed: true,
    });

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(await getBlob()!.arrayBuffer());
    const ws = outWb.getWorksheet('Báo cáo')!;

    // Row 12 is Doanh thu vé quầy (đ), row 14 is header, rows 15..17 are Máng 1..3
    expect(ws.getRow(12).getCell(1).value).toBe('Doanh thu vé quầy (đ)');
    expect(ws.getRow(12).getCell(2).value).toBe(100_000_000);
    expect(ws.getRow(14).getCell(1).value).toBe('Máng');
    expect(ws.getRow(15).getCell(9).value).toBe('8 giờ 30 phút');
    expect(ws.getRow(16).getCell(9).value).toBe('8 giờ 30 phút');
    expect(ws.getRow(17).getCell(9).value).toBe('10 giờ 30 phút');
  });

  it('F5: filtered [A, B] export supports explicit split revenues & equal-total re-split with accurate Tổng cộng', async () => {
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
        // Equal-total re-split on 2026-11-03 (template has H=148,170,000, I=null, J=70,460,000, K=218,630,000)
        date: '2026-11-03',
        matrix: m,
        totalPassengers: 3328,
        meta: {
          ...EMPTY_META,
          counterRevenue: 218_630_000,
          mang1Revenue: 150_000_000,
          mang3Revenue: 68_630_000,
        },
        schedules: openSchedules,
        closed: true,
      },
      {
        date: '2026-11-07',
        matrix: m,
        totalPassengers: 5755,
        meta: {
          ...EMPTY_META,
          counterRevenue: 0,
          mang1Revenue: 200_000_000,
          mang3Revenue: 188_850_000,
        },
        schedules: {
          1: openSchedules[1],
          2: { openTime: '00:00', closeTime: '00:00', pausedMinutes: 0, pauseLogs: [] },
          3: openSchedules[3],
        },
        closed: true,
      },
    ];

    await exportExcel({
      date: '2026-11-07',
      matrix: m,
      metrics: reportMetrics(m, EMPTY_META, openSchedules),
      meta: EMPTY_META,
      schedules: openSchedules,
      entries: [],
      closed: true,
      allDaysPayloads,
      dateRange: { fromDate: '2026-11-03', toDate: '2026-11-07' },
      fullExport: false,
    });

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(await getBlob()!.arrayBuffer());
    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;

    // Row 3: 2026-11-03 re-split
    expect(wsSummary.getRow(3).getCell(8).value).toBe(150_000_000);
    expect(wsSummary.getRow(3).getCell(9).value).toBe(0);
    expect(wsSummary.getRow(3).getCell(10).value).toBe(68_630_000);
    expect((wsSummary.getRow(3).getCell(11).value as { formula?: string; result?: number }).result).toBe(218_630_000);

    // Row 4: 2026-11-04 unsplit preserved (H=null, I=0, J=null, K=279,220,000)
    expect(wsSummary.getRow(4).getCell(8).value).toBeNull();
    expect(wsSummary.getRow(4).getCell(9).value).toBe(0);
    expect(wsSummary.getRow(4).getCell(10).value).toBeNull();
    expect(wsSummary.getRow(4).getCell(11).value).toBe(279_220_000);

    // Row 7: 2026-11-07 explicit split with M2 closed ('CLOSE')
    expect(wsSummary.getRow(7).getCell(8).value).toBe(200_000_000);
    expect(wsSummary.getRow(7).getCell(9).value).toBe('CLOSE');
    expect(wsSummary.getRow(7).getCell(10).value).toBe(188_850_000);
    expect((wsSummary.getRow(7).getCell(11).value as { formula?: string; result?: number }).result).toBe(388_850_000);

    // Row 8: Tổng cộng (2026-11-03..2026-11-07 includes preserved 2026-11-06 = 334,050,000)
    const totK = wsSummary.getRow(8).getCell(11).value as { formula?: string; result?: number };
    expect(totK.formula).toBe('SUM(K3:K7)');
    expect(totK.result).toBe(218_630_000 + 279_220_000 + 313_745_000 + 334_050_000 + 388_850_000);
  });
});
