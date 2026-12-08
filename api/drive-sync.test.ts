import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { EMPTY_META, emptyMatrix } from '../src/report/compute';
import {
  CLOSED_CHUTE_MARKER,
  DRIVE_FILE_ID,
  DRIVE_FILE_NAME,
  DRIVE_FOLDER_ID,
  type DaySyncPayload,
} from '../src/report/driveWorkbook';

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: execFileMock,
  };
});

import handler, { defaultDownloadDriveBuffer, syncDriveWorkbook } from './drive-sync';

function makePayload(overrides: Partial<DaySyncPayload> = {}): DaySyncPayload {
  return {
    date: '2026-11-10',
    matrix: emptyMatrix(),
    totalPassengers: 0,
    meta: { ...EMPTY_META },
    schedules: {
      1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
    },
    closed: false,
    ...overrides,
  };
}

function getDateStr(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'string') return val.slice(0, 10);
  return '';
}

function findSummaryRow(ws: ExcelJS.Worksheet, dateStr: string): ExcelJS.Row {
  for (let r = 3; r <= ws.rowCount; r++) {
    const v = ws.getRow(r).getCell(1).value;
    if (String(v ?? '').trim() === 'Tổng cộng') break;
    if (getDateStr(v) === dateStr) return ws.getRow(r);
  }
  throw new Error(`Summary row ${dateStr} not found`);
}

function findSchedRow(ws: ExcelJS.Worksheet, dateStr: string): ExcelJS.Row {
  for (let r = 5; r <= ws.rowCount; r++) {
    if (getDateStr(ws.getRow(r).getCell(1).value) === dateStr) return ws.getRow(r);
  }
  throw new Error(`Sched row ${dateStr} not found`);
}

function findMatrixBlockStart(ws: ExcelJS.Worksheet, dateStr: string): number {
  for (let r = 4; r <= ws.rowCount; r += 11) {
    if (getDateStr(ws.getRow(r).getCell(1).value) === dateStr) return r;
  }
  throw new Error(`Matrix block ${dateStr} not found`);
}

function countFormulaErrors(wb: ExcelJS.Workbook): string[] {
  const errs: string[] = [];
  const bad = new Set(['#VALUE!', '#REF!', '#NAME?', '#DIV/0!', '#N/A', '#NUM!']);
  wb.eachSheet((ws) => {
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      row.eachCell({ includeEmpty: false }, (cell, c) => {
        const v = cell.value;
        if (typeof v === 'string' && bad.has(v)) {
          errs.push(`${ws.name}!R${r}C${c}=${v}`);
        } else if (v && typeof v === 'object' && 'result' in v) {
          const res = (v as { result: unknown }).result;
          if (typeof res === 'string' && bad.has(res)) {
            errs.push(`${ws.name}!R${r}C${c}=${res}`);
          } else if (res && typeof res === 'object' && 'error' in (res as Record<string, unknown>)) {
            errs.push(`${ws.name}!R${r}C${c}=${String((res as { error: unknown }).error)}`);
          }
        }
      });
    });
  });
  return errs;
}

describe('/api/drive-sync (syncDriveWorkbook)', () => {
  afterEach(() => {
    execFileMock.mockReset();
    vi.unstubAllEnvs();
  });

  it('enforces Drive folder & file ID restrictions and valid ISO date', async () => {
    await expect(
      syncDriveWorkbook({ ...makePayload(), driveFolderId: 'wrong-folder' }),
    ).rejects.toThrow('Forbidden folder ID');

    await expect(
      syncDriveWorkbook({ ...makePayload(), driveFileId: 'wrong-file' }),
    ).rejects.toThrow('Forbidden file ID');

    await expect(
      syncDriveWorkbook({ ...makePayload({ date: '2026-02-30' }) }),
    ).rejects.toThrow('Invalid date');
  });

  it('downloads live Drive workbook first, preserves historical rows, auto-fills missing gap days with SLOSE across all 3 sheets, and handles EROFS', { timeout: 15_000 }, async () => {
    const templateBuf = fs.readFileSync(`public/${DRIVE_FILE_NAME}`);
    let uploadedBuf: Buffer | null = null;

    const m = emptyMatrix();
    m['0830'].line1 = { single: 100, double: 20, rides: 120, passengers: 140 };

    const result = await syncDriveWorkbook(
      {
        ...makePayload({
          date: '2026-11-10',
          matrix: m,
          totalPassengers: 140,
          meta: {
            cableCarVisitors: 500,
            paidGateVisitors: 130,
            freeGateVisitors: 10,
            nightComboVisitors: 0,
            counterRevenue: 35000000,
          },
          closed: true,
        }),
        driveFolderId: DRIVE_FOLDER_ID,
        driveFileId: DRIVE_FILE_ID,
        reconcileFromDate: '2026-11-05',
        reconcileToDate: '2026-11-10',
      },
      {
        accessToken: 'test-token',
        downloadDriveBuffer: vi.fn(async () => templateBuf),
        writeLocalBuffer: vi.fn(() => {
          const err = new Error('EROFS: read-only file system') as NodeJS.ErrnoException;
          err.code = 'EROFS';
          throw err;
        }),
        uploadDriveBuffer: vi.fn(async (_id, buf) => {
          uploadedBuf = buf;
          return true;
        }),
      },
    );

    expect(result.synced).toBe(true);
    expect(result.mode).toBe('drive-api');
    expect(result.source).toBe('drive-live');
    expect(uploadedBuf).not.toBeNull();

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(new Uint8Array(uploadedBuf!).buffer);

    expect(countFormulaErrors(outWb)).toEqual([]);

    // Historical 2026-01-01 H/I/J/K & B & C preserved
    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const r0101 = findSummaryRow(wsSummary, '2026-01-01');
    expect(r0101.getCell(2).value).toBe(6012);
    expect(r0101.getCell(8).value).toBe(231540000);
    expect(r0101.getCell(10).value).toBe(236310000);

    // Closed day 2026-11-09 marked SLOSE (FFFF0000) on all 3 sheets while historical operating 2026-11-07 & 2026-11-08 are preserved
    const wsSched = outWb.getWorksheet('Thời gian vận hành')!;
    const wsMatrix = outWb.getWorksheet('MA TRẬN GIỜ')!;

    for (const gapDate of ['2026-11-09']) {
      const sRow = findSummaryRow(wsSummary, gapDate);
      expect(sRow.getCell(11).value).toBe(CLOSED_CHUTE_MARKER);
      expect((sRow.getCell(11).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');

      const scRow = findSchedRow(wsSched, gapDate);
      for (const col of [14, 27, 40]) {
        expect(scRow.getCell(col).value).toBe(CLOSED_CHUTE_MARKER);
        expect((scRow.getCell(col).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
      }

      const mStart = findMatrixBlockStart(wsMatrix, gapDate);
      for (const col of [5, 8, 11, 14, 17, 20]) {
        expect(wsMatrix.getRow(mStart + 10).getCell(col).value).toBe(CLOSED_CHUTE_MARKER);
        expect((wsMatrix.getRow(mStart + 10).getCell(col).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFF0000');
      }
    }

    // 2026-11-10 is open with 35,000,000 revenue
    const r10 = findSummaryRow(wsSummary, '2026-11-10');
    expect(r10.getCell(11).value).toBe(35000000);
    const sc10 = findSchedRow(wsSched, '2026-11-10');
    expect(sc10.getCell(14).value).not.toBe(CLOSED_CHUTE_MARKER);

    // Re-opening a previously SLOSE day (2026-11-09) restores open styles & formulas across all 3 sheets
    let reopenedBuf: Buffer | null = null;
    const reopenResult = await syncDriveWorkbook(
      {
        ...makePayload({
          date: '2026-11-09',
          matrix: m,
          totalPassengers: 140,
          meta: {
            cableCarVisitors: 600,
            paidGateVisitors: 130,
            freeGateVisitors: 10,
            nightComboVisitors: 0,
            counterRevenue: 45000000,
          },
          closed: true,
        }),
        reconcileFromDate: '2026-11-05',
        reconcileToDate: '2026-11-10',
      },
      {
        accessToken: 'test-token',
        downloadDriveBuffer: vi.fn(async () => uploadedBuf),
        writeLocalBuffer: vi.fn(),
        uploadDriveBuffer: vi.fn(async (_id, buf) => {
          reopenedBuf = buf;
          return true;
        }),
      },
    );

    expect(reopenResult.synced).toBe(true);
    const reopenedWb = new ExcelJS.Workbook();
    await reopenedWb.xlsx.load(new Uint8Array(reopenedBuf!).buffer);
    expect(countFormulaErrors(reopenedWb)).toEqual([]);

    const reopenedSum09 = findSummaryRow(reopenedWb.getWorksheet('Báo Cáo Tổng Hợp')!, '2026-11-09');
    expect(reopenedSum09.getCell(11).value).toBe(45000000);
    expect((reopenedSum09.getCell(11).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFECFDF5');

    const reopenedSched09 = findSchedRow(reopenedWb.getWorksheet('Thời gian vận hành')!, '2026-11-09');
    for (const col of [14, 27, 40]) {
      expect(reopenedSched09.getCell(col).value).not.toBe(CLOSED_CHUTE_MARKER);
      expect((reopenedSched09.getCell(col).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFFFFDF0');
    }

    const reopenedM09 = findMatrixBlockStart(reopenedWb.getWorksheet('MA TRẬN GIỜ')!, '2026-11-09');
    expect(reopenedWb.getWorksheet('MA TRẬN GIỜ')!.getRow(reopenedM09 + 10).getCell(5).value).not.toBe(CLOSED_CHUTE_MARKER);
    expect((reopenedWb.getWorksheet('MA TRẬN GIỜ')!.getRow(reopenedM09 + 10).getCell(5).fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe('FFE2E8F0');

    // Partial-chute historical day 2026-10-29 has Máng 2 marked 'CLOSE' across all 3 sheets
    const sched29 = findSchedRow(reopenedWb.getWorksheet('Thời gian vận hành')!, '2026-10-29');
    expect(sched29.getCell(27).value).toBe('CLOSE');
    const sum29 = findSummaryRow(reopenedWb.getWorksheet('Báo Cáo Tổng Hợp')!, '2026-10-29');
    expect(sum29.getCell(9).value).toBe('CLOSE');
    const m29 = findMatrixBlockStart(reopenedWb.getWorksheet('MA TRẬN GIỜ')!, '2026-10-29');
    expect(reopenedWb.getWorksheet('MA TRẬN GIỜ')!.getRow(m29 + 10).getCell(11).value).toBe('CLOSE');
    expect(reopenedWb.getWorksheet('MA TRẬN GIỜ')!.getRow(m29 + 10).getCell(14).value).toBe('CLOSE');
  });

  it('rejects instead of returning synced: true on EROFS when Drive upload and gdrive CLI both fail, and skips default CLI on unpatched publicFile', { timeout: 15_000 }, async () => {
    const templateBuf = fs.readFileSync(`public/${DRIVE_FILE_NAME}`);
    const erofsErr = () => {
      const err = new Error('EROFS: read-only file system') as NodeJS.ErrnoException;
      err.code = 'EROFS';
      throw err;
    };

    // Case 1: explicit runGdriveCliUpdate throws + uploadDriveBuffer returns false + EROFS -> must reject
    await expect(
      syncDriveWorkbook(makePayload({ date: '2026-11-10' }), {
        accessToken: 'test-token',
        downloadDriveBuffer: vi.fn(async () => templateBuf),
        writeLocalBuffer: vi.fn(erofsErr),
        uploadDriveBuffer: vi.fn(async () => false),
        fileExists: vi.fn(() => true),
        runGdriveCliUpdate: vi.fn(async () => {
          throw new Error('gdrive missing');
        }),
      }),
    ).rejects.toThrow(/Không thể đồng bộ Google Drive/);

    // Case 2: runGdriveCliUpdate omitted + fileExists returns true + EROFS -> must reject without invoking CLI on unpatched static publicFile
    const fileExistsSpy = vi.fn(() => true);
    await expect(
      syncDriveWorkbook(makePayload({ date: '2026-11-10' }), {
        accessToken: 'test-token',
        downloadDriveBuffer: vi.fn(async () => templateBuf),
        writeLocalBuffer: vi.fn(erofsErr),
        uploadDriveBuffer: vi.fn(async () => false),
        fileExists: fileExistsSpy,
      }),
    ).rejects.toThrow(/Không thể đồng bộ Google Drive/);
    expect(fileExistsSpy).not.toHaveBeenCalled();
  });

  it('handler returns HTTP 400 when request body is missing or not a JSON object', async () => {
    for (const badBody of [undefined, null, 'null', 123, []]) {
      let statusCode = 0;
      let payload: unknown = null;
      await handler(
        { method: 'POST', body: badBody },
        {
          status(code: number) {
            statusCode = code;
            return {
              json(data: unknown) {
                payload = data;
              },
            };
          },
        },
      );
      expect(statusCode).toBe(400);
      expect(payload).toEqual({ error: 'Invalid request body: expected JSON object.' });
    }
  });

  it('F6: defaultDownloadDriveBuffer invokes gdrive readonly download --out <tmpFile>, returns bytes, and cleans up tmpDir on success and error', async () => {
    const templateBuf = fs.readFileSync(`public/${DRIVE_FILE_NAME}`);
    let capturedOutPath = '';

    // 1. Success path via defaultDownloadDriveBuffer directly
    execFileMock.mockImplementation((cmd: string, args: string[], opts: unknown, cb?: unknown) => {
      const callback = (typeof opts === 'function' ? opts : cb) as (err: Error | null, stdout?: string, stderr?: string) => void;
      expect(cmd).toBe('gdrive');
      expect(args.slice(0, 4)).toEqual(['readonly', 'download', DRIVE_FILE_ID, '--out']);
      capturedOutPath = args[4]!;
      expect(path.basename(capturedOutPath)).toBe(DRIVE_FILE_NAME);
      expect(path.basename(path.dirname(capturedOutPath))).toMatch(/^mt-drive-/);
      fs.writeFileSync(capturedOutPath, templateBuf);
      callback(null, '', '');
    });

    const downloaded = await defaultDownloadDriveBuffer(DRIVE_FILE_ID);
    expect(downloaded).not.toBeNull();
    expect(Buffer.compare(downloaded!, templateBuf)).toBe(0);
    expect(fs.existsSync(path.dirname(capturedOutPath))).toBe(false);

    // 2. Error path via syncDriveWorkbook (no downloadDriveBuffer dep, no accessToken): cleans up tmpDir and falls back to local-template
    execFileMock.mockReset();
    let errorOutPath = '';
    execFileMock.mockImplementation((_cmd: string, args: string[], opts: unknown, cb?: unknown) => {
      const callback = (typeof opts === 'function' ? opts : cb) as (err: Error | null, stdout?: string, stderr?: string) => void;
      errorOutPath = args[4]!;
      callback(new Error('gdrive cli failed'));
    });

    vi.stubEnv('GOOGLE_DRIVE_ACCESS_TOKEN', '');
    const res = await syncDriveWorkbook(
      makePayload({
        date: '2026-11-10',
        meta: { ...EMPTY_META, mang1Revenue: 60_000_000, mang3Revenue: 40_000_000 },
      }),
      {
        readLocalBuffer: () => templateBuf,
        writeLocalBuffer: vi.fn(),
        uploadDriveBuffer: vi.fn(async () => true),
      },
    );

    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.dirname(errorOutPath))).toBe(false);
    expect(res.source).toBe('local-template');
    expect(res.mode).toBe('drive-api');
  });

  it('F5: syncDriveWorkbook applies equal-total re-split on 2026-01-01 while preserving 2026-10-11 Máng 2 (31,605,000)', { timeout: 15_000 }, async () => {
    const templateBuf = fs.readFileSync(`public/${DRIVE_FILE_NAME}`);
    let uploadedBuf: Buffer | null = null;

    const result = await syncDriveWorkbook(
      makePayload({
        date: '2026-01-01',
        totalPassengers: 6012,
        meta: {
          cableCarVisitors: 13895,
          paidGateVisitors: 0,
          freeGateVisitors: 0,
          nightComboVisitors: 0,
          counterRevenue: 467_850_000,
          mang1Revenue: 200_000_000,
          mang3Revenue: 267_850_000,
        },
        schedules: {},
        closed: true,
      }),
      {
        accessToken: 'test-token',
        downloadDriveBuffer: vi.fn(async () => templateBuf),
        writeLocalBuffer: vi.fn(),
        uploadDriveBuffer: vi.fn(async (_id, buf) => {
          uploadedBuf = buf;
          return true;
        }),
      },
    );

    expect(result.synced).toBe(true);
    expect(uploadedBuf).not.toBeNull();

    const outWb = new ExcelJS.Workbook();
    await outWb.xlsx.load(new Uint8Array(uploadedBuf!).buffer);
    expect(countFormulaErrors(outWb)).toEqual([]);

    const wsSummary = outWb.getWorksheet('Báo Cáo Tổng Hợp')!;
    const r0101 = findSummaryRow(wsSummary, '2026-01-01');
    expect(r0101.getCell(8).value).toBe(200_000_000);
    expect(r0101.getCell(9).value).toBe(0);
    expect(r0101.getCell(10).value).toBe(267_850_000);
    const k0101 = r0101.getCell(11).value as { formula?: string; result?: number };
    expect(k0101.formula).toBe('IF(COUNT(H3:J3)>0, SUM(H3:J3), "")');
    expect(k0101.result).toBe(467_850_000);

    const r1011 = findSummaryRow(wsSummary, '2026-10-11');
    expect(r1011.getCell(8).value).toBe(52_330_000);
    expect(r1011.getCell(9).value).toBe(31_605_000);
    expect(r1011.getCell(10).value).toBe(115_080_000);
    expect((r1011.getCell(11).value as { result?: number }).result).toBe(199_015_000);
  });
});
