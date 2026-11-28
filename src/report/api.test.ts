import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_META, emptyMatrix, reportMetrics } from './compute';
import { minutesToHHMM } from '../entries/model';

const { getDocsMock, getDocMock, collectionMock, docMock } = vi.hoisted(() => ({
  getDocsMock: vi.fn(),
  getDocMock: vi.fn(),
  collectionMock: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
  docMock: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
}));

vi.mock('../firebase', () => ({
  db: { __mockDb: true },
}));

vi.mock('firebase/firestore', () => ({
  collection: collectionMock,
  doc: docMock,
  getDoc: getDocMock,
  getDocs: getDocsMock,
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(),
  setDoc: vi.fn(),
}));

import { fetchAllEnteredDays } from './api';

describe('R2: fetchAllEnteredDays schedule pauseLogs preservation', () => {
  beforeEach(() => {
    getDocsMock.mockReset();
    getDocMock.mockReset();
  });

  it('preserves pauseLogs as undefined when missing in Firestore (legacy pausedMinutes) and [] when explicitly empty', async () => {
    getDocsMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'days') {
        return { docs: [{ id: '2026-11-10' }] };
      }
      if (ref.path === 'days/2026-11-10/schedules') {
        return {
          docs: [
            // Mang 1: missing pauseLogs field, legacy pausedMinutes: 45
            { id: '1', data: () => ({ openTime: '08:30', closeTime: '17:00', pausedMinutes: 45 }) },
            // Mang 2: explicit empty pauseLogs: [], legacy pausedMinutes: 50 (07/11 case -> 0 paused)
            { id: '2', data: () => ({ openTime: '08:30', closeTime: '17:00', pausedMinutes: 50, pauseLogs: [] }) },
            // Mang 3: populated pauseLogs
            {
              id: '3',
              data: () => ({
                openTime: '08:30',
                closeTime: '19:00',
                pausedMinutes: 30,
                pauseLogs: [
                  { id: 'r1', category: 'rain', startTime: '14:00', endTime: '14:30', durationMinutes: 30, note: '' },
                ],
              }),
            },
          ],
        };
      }
      return { docs: [] };
    });

    getDocMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'days/2026-11-10') {
        return { data: () => ({ counterRevenue: 100000000, closed: false }) };
      }
      return { data: () => undefined };
    });

    const days = await fetchAllEnteredDays();
    const d10 = days.find((d) => d.date === '2026-11-10');
    expect(d10).toBeDefined();

    // Missing pauseLogs stays undefined (NOT [])
    expect(d10!.schedules[1]!.pauseLogs).toBeUndefined();
    // Explicit [] stays []
    expect(d10!.schedules[2]!.pauseLogs).toEqual([]);
    // Populated pauseLogs preserved
    expect(d10!.schedules[3]!.pauseLogs).toHaveLength(1);

    // reportMetrics computes exact running hours for all three cases
    const metrics = reportMetrics(emptyMatrix(), EMPTY_META, d10!.schedules);
    expect(minutesToHHMM(metrics.mangs[0]!.runMinutes)).toBe('07:45'); // 8h30 - 45m
    expect(minutesToHHMM(metrics.mangs[1]!.runMinutes)).toBe('08:30'); // 8h30 - 0m
    expect(minutesToHHMM(metrics.mangs[2]!.runMinutes)).toBe('10:00'); // 10h30 - 30m
  });

  it('includes a day in fetchAllEnteredDays when only pauseLogs is present on a schedule', async () => {
    getDocsMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'days') {
        return { docs: [{ id: '2026-11-12' }] };
      }
      if (ref.path === 'days/2026-11-12/schedules') {
        return {
          docs: [
            {
              id: '1',
              data: () => ({
                openTime: '',
                closeTime: '',
                pausedMinutes: 0,
                pauseLogs: [
                  { id: 'm1', category: 'maintenance', lineScope: 'line1', startTime: '09:00', endTime: '09:30', durationMinutes: 30, note: '' },
                ],
              }),
            },
          ],
        };
      }
      return { docs: [] };
    });

    getDocMock.mockImplementation(async () => ({ data: () => undefined }));

    const days = await fetchAllEnteredDays();
    const d12 = days.find((d) => d.date === '2026-11-12');
    expect(d12).toBeDefined();
    expect(d12!.schedules[1]!.pauseLogs).toHaveLength(1);
  });

  it('filters Firestore days strictly to [fromDate, toDate] when range is passed to fetchAllEnteredDays', async () => {
    getDocsMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'days') {
        return { docs: [{ id: '2026-11-08' }, { id: '2026-11-10' }, { id: '2026-11-12' }] };
      }
      return { docs: [] };
    });
    getDocMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'days/2026-11-10') {
        return { data: () => ({ counterRevenue: 80000000, closed: true }) };
      }
      return { data: () => ({ counterRevenue: 50000000, closed: true }) };
    });

    const days = await fetchAllEnteredDays(undefined, {
      fromDate: '2026-11-09',
      toDate: '2026-11-11',
    });
    expect(days.map((d) => d.date)).toEqual(['2026-11-10']);
  });
});
