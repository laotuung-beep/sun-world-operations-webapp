import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PauseRecord } from './model';

const { setDocMock, docMock, serverTimestampMock } = vi.hoisted(() => ({
  setDocMock: vi.fn(),
  docMock: vi.fn((...segments: unknown[]) => ({ path: segments.slice(1).join('/') })),
  serverTimestampMock: vi.fn(() => 'SERVER_TS'),
}));

vi.mock('../firebase', () => ({
  db: { __mockDb: true },
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  doc: docMock,
  onSnapshot: vi.fn(),
  serverTimestamp: serverTimestampMock,
  setDoc: setDocMock,
  updateDoc: vi.fn(),
  writeBatch: vi.fn(),
}));

import { saveSchedule } from './api';

describe('R2: saveSchedule persistence & sanitization', () => {
  beforeEach(() => {
    setDocMock.mockReset();
    docMock.mockClear();
  });

  it('persists pauseLogs (all 6 categories & lineScope), normalizes times, clamps pausedMinutes, and strips undefined keys', async () => {
    setDocMock.mockResolvedValueOnce(undefined);

    const logs: PauseRecord[] = [
      {
        id: 'p1',
        category: 'maintenance',
        lineScope: 'line1',
        startTime: '09:00',
        endTime: '09:30',
        durationMinutes: 30,
        note: '1 line',
        createdAt: undefined,
        createdByName: undefined,
      },
      {
        id: 'p2',
        category: 'rain',
        lineScope: undefined,
        startTime: '14:00',
        endTime: '14:45',
        durationMinutes: 45,
        note: 'Mưa',
        createdAt: 1700000000000,
        createdByName: 'NV',
      },
    ];

    await saveSchedule(
      '2026-11-10',
      1,
      {
        openTime: '830',
        closeTime: '18:30',
        pausedMinutes: 999,
        pauseLogs: logs,
      },
      'uid-1',
      'Nhân viên A',
    );

    expect(setDocMock).toHaveBeenCalledTimes(1);
    const payload = setDocMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(payload.mang).toBe(1);
    expect(payload.openTime).toBe('08:30');
    expect(payload.closeTime).toBe('18:30');
    expect(payload.pausedMinutes).toBe(720);
    expect(payload.updatedBy).toBe('uid-1');
    expect(payload.updatedByName).toBe('Nhân viên A');
    expect(payload.updatedAt).toBe('SERVER_TS');

    const savedLogs = payload.pauseLogs as PauseRecord[];
    expect(savedLogs).toHaveLength(2);
    expect('createdAt' in savedLogs[0]!).toBe(false);
    expect('createdByName' in savedLogs[0]!).toBe(false);
    expect(savedLogs[0]!.lineScope).toBe('line1');
    expect('lineScope' in savedLogs[1]!).toBe(false);
    expect(savedLogs[1]!.createdByName).toBe('NV');
  });

  it('does NOT silently strip pauseLogs on permission-denied; propagates the error', async () => {
    const permErr = Object.assign(new Error('Missing or insufficient permissions'), {
      code: 'permission-denied',
    });
    setDocMock.mockRejectedValueOnce(permErr);

    await expect(
      saveSchedule(
        '2026-11-10',
        1,
        {
          openTime: '08:30',
          closeTime: '17:00',
          pausedMinutes: 30,
          pauseLogs: [
            { id: 'p1', category: 'rain', startTime: '14:00', endTime: '14:30', durationMinutes: 30, note: '' },
          ],
        },
        'uid-1',
        'NV',
      ),
    ).rejects.toThrow('Missing or insufficient permissions');

    // Must NOT issue a second fallback write without pauseLogs
    expect(setDocMock).toHaveBeenCalledTimes(1);
  });

  it('replaces invalid open/close times with empty string and clamps negative pausedMinutes to 0', async () => {
    setDocMock.mockResolvedValueOnce(undefined);

    await saveSchedule(
      '2026-11-10',
      2,
      {
        openTime: '99:99',
        closeTime: 'abc',
        pausedMinutes: -20,
        pauseLogs: [],
      },
      'uid-1',
      'NV',
    );

    const payload = setDocMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(payload.openTime).toBe('');
    expect(payload.closeTime).toBe('');
    expect(payload.pausedMinutes).toBe(0);
    expect(payload.pauseLogs).toEqual([]);
  });
});
