import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_META, emptyMatrix, reportMetrics, type DayMeta } from './compute';
import { minutesToHHMM } from '../entries/model';

const {
  getDocsMock,
  getDocMock,
  setDocMock,
  onSnapshotMock,
  serverTimestampMock,
  collectionMock,
  docMock,
  hookState,
} = vi.hoisted(() => ({
  getDocsMock: vi.fn(),
  getDocMock: vi.fn(),
  setDocMock: vi.fn(),
  onSnapshotMock: vi.fn(),
  serverTimestampMock: vi.fn(() => '__SERVER_TS__'),
  collectionMock: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
  docMock: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
  hookState: { value: null as unknown, setValue: null as ((v: unknown) => void) | null },
}));

vi.mock('react', () => ({
  useState: (init: unknown) => {
    hookState.value = init;
    hookState.setValue = (next: unknown) => {
      hookState.value = typeof next === 'function' ? (next as (p: unknown) => unknown)(hookState.value) : next;
    };
    return [hookState.value, hookState.setValue] as const;
  },
  useEffect: (fn: () => void | (() => void)) => {
    fn();
  },
  useMemo: (fn: () => unknown) => fn(),
  useRef: (init: unknown) => ({ current: init }),
}));

vi.mock('../firebase', () => ({
  db: { __mockDb: true },
}));

vi.mock('firebase/firestore', () => ({
  collection: collectionMock,
  doc: docMock,
  getDoc: getDocMock,
  getDocs: getDocsMock,
  onSnapshot: onSnapshotMock,
  serverTimestamp: serverTimestampMock,
  setDoc: setDocMock,
}));

import { fetchAllEnteredDays, readDayMeta, saveMeta, useDay } from './api';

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

describe('F2: readDayMeta, saveMeta, fetchAllEnteredDays & useDay split revenue', () => {
  beforeEach(() => {
    getDocsMock.mockReset();
    getDocMock.mockReset();
    setDocMock.mockReset();
    onSnapshotMock.mockReset();
    setDocMock.mockResolvedValue(undefined);
    hookState.value = null;
    hookState.setValue = null;
  });

  it('readDayMeta omits missing/non-finite split fields while preserving explicit 0 and values', () => {
    const legacy = readDayMeta({
      cableCarVisitors: 1000,
      paidGateVisitors: 400,
      freeGateVisitors: 20,
      nightComboVisitors: 10,
      counterRevenue: 122_290_000,
    });
    expect(legacy.counterRevenue).toBe(122_290_000);
    expect('mang1Revenue' in legacy).toBe(false);
    expect('mang2Revenue' in legacy).toBe(false);
    expect('mang3Revenue' in legacy).toBe(false);

    const splitZero = readDayMeta({
      mang1Revenue: 0,
      mang2Revenue: 31_605_000,
      mang3Revenue: 150_000_000,
      counterRevenue: 181_605_000,
    });
    expect(splitZero.mang1Revenue).toBe(0);
    expect(splitZero.mang2Revenue).toBe(31_605_000);
    expect(splitZero.mang3Revenue).toBe(150_000_000);
    expect('mang1Revenue' in splitZero).toBe(true);

    const malformed = readDayMeta({
      mang1Revenue: '100',
      mang2Revenue: NaN,
      mang3Revenue: Infinity,
    });
    expect('mang1Revenue' in malformed).toBe(false);
    expect('mang2Revenue' in malformed).toBe(false);
    expect('mang3Revenue' in malformed).toBe(false);
  });

  it('saveMeta strips undefined split keys, preserves explicit 0, computes counterRevenue, and sanitizes values', async () => {
    const actor = { uid: 'u1', name: 'A'.repeat(120) };

    // 1) Legacy unsplit save: undefined split fields stripped, counterRevenue preserved
    await saveMeta(
      '2026-11-05',
      {
        cableCarVisitors: 500,
        paidGateVisitors: 200,
        freeGateVisitors: 10,
        nightComboVisitors: 5,
        counterRevenue: 150_000_000,
        mang1Revenue: undefined,
        mang2Revenue: undefined,
        mang3Revenue: undefined,
        extraHack: 999,
      } as DayMeta & { extraHack: number },
      actor,
    );

    expect(setDocMock).toHaveBeenCalledTimes(1);
    const [ref1, payload1, opts1] = setDocMock.mock.calls[0] as [
      { path: string },
      Record<string, unknown>,
      { merge: boolean },
    ];
    expect(ref1.path).toBe('days/2026-11-05');
    expect(opts1).toEqual({ merge: true });
    expect('mang1Revenue' in payload1).toBe(false);
    expect('mang2Revenue' in payload1).toBe(false);
    expect('mang3Revenue' in payload1).toBe(false);
    expect('extraHack' in payload1).toBe(false);
    expect(payload1.counterRevenue).toBe(150_000_000);
    expect((payload1.metaUpdatedByName as string).length).toBe(100);
    expect(payload1.metaUpdatedAt).toBe('__SERVER_TS__');

    // 2) Split save with explicit 0 and floats/negatives -> preserves 0, strips mang2Revenue if undefined, sets sum
    await saveMeta(
      '2026-11-27',
      {
        cableCarVisitors: -5,
        paidGateVisitors: 100.6,
        freeGateVisitors: 0,
        nightComboVisitors: 0,
        counterRevenue: 0,
        mang1Revenue: 0,
        mang3Revenue: 80_000_000.4,
      },
      actor,
    );

    const [, payload2] = setDocMock.mock.calls[1] as [unknown, Record<string, unknown>];
    expect(payload2.cableCarVisitors).toBe(0);
    expect(payload2.paidGateVisitors).toBe(101);
    expect('mang1Revenue' in payload2).toBe(true);
    expect(payload2.mang1Revenue).toBe(0);
    expect('mang2Revenue' in payload2).toBe(false);
    expect(payload2.mang3Revenue).toBe(80_000_000);
    expect(payload2.counterRevenue).toBe(80_000_000);
  });

  it('fetchAllEnteredDays reads split revenues, preserves 0 vs undefined, and includes split-only docs via hasMeta', async () => {
    getDocsMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'days') {
        return {
          docs: [
            { id: '2026-11-05' }, // legacy unsplit
            { id: '2026-11-27' }, // split-only doc with counterRevenue: 0 in raw doc
            { id: '2026-11-28' }, // explicit split zeros (mang1=0, mang3=0) -> hasSplitRevenue = true
            { id: '2026-11-29' }, // completely empty doc -> excluded
          ],
        };
      }
      return { docs: [] };
    });

    getDocMock.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'days/2026-11-05') {
        return { data: () => ({ counterRevenue: 120_000_000, closed: true }) };
      }
      if (ref.path === 'days/2026-11-27') {
        return { data: () => ({ mang1Revenue: 50_000_000, mang3Revenue: 70_000_000, counterRevenue: 0 }) };
      }
      if (ref.path === 'days/2026-11-28') {
        return { data: () => ({ mang1Revenue: 0, mang3Revenue: 0 }) };
      }
      if (ref.path === 'days/2026-11-29') {
        return { data: () => ({ cableCarVisitors: 0, counterRevenue: 0, closed: false }) };
      }
      return { data: () => undefined };
    });

    const days = await fetchAllEnteredDays();
    expect(days.map((d) => d.date)).toEqual(['2026-11-05', '2026-11-27', '2026-11-28']);

    const d05 = days[0]!;
    expect(d05.meta.counterRevenue).toBe(120_000_000);
    expect('mang1Revenue' in d05.meta).toBe(false);

    const d27 = days[1]!;
    expect(d27.meta.mang1Revenue).toBe(50_000_000);
    expect(d27.meta.mang3Revenue).toBe(70_000_000);
    expect('mang2Revenue' in d27.meta).toBe(false);

    const d28 = days[2]!;
    expect(d28.meta.mang1Revenue).toBe(0);
    expect(d28.meta.mang3Revenue).toBe(0);
  });

  it('useDay maps split revenues and omits missing split fields from snapshot data', () => {
    let onNext: ((snap: { data: () => Record<string, unknown> }) => void) | undefined;
    onSnapshotMock.mockImplementation((_ref, cb) => {
      onNext = cb;
      return () => {};
    });

    useDay('2026-11-27');
    expect(onSnapshotMock).toHaveBeenCalledTimes(1);

    onNext!({
      data: () => ({
        cableCarVisitors: 2000,
        paidGateVisitors: 900,
        freeGateVisitors: 50,
        nightComboVisitors: 10,
        counterRevenue: 0,
        mang1Revenue: 0,
        mang2Revenue: 31_605_000,
        mang3Revenue: 110_000_000,
        closed: false,
      }),
    });

    const info = hookState.value as { meta: DayMeta; closed: boolean };
    expect(info.meta.mang1Revenue).toBe(0);
    expect(info.meta.mang2Revenue).toBe(31_605_000);
    expect(info.meta.mang3Revenue).toBe(110_000_000);

    onNext!({
      data: () => ({
        counterRevenue: 95_000_000,
        closed: true,
      }),
    });

    const legacyInfo = hookState.value as { meta: DayMeta; closed: boolean };
    expect(legacyInfo.meta.counterRevenue).toBe(95_000_000);
    expect('mang1Revenue' in legacyInfo.meta).toBe(false);
    expect('mang2Revenue' in legacyInfo.meta).toBe(false);
    expect('mang3Revenue' in legacyInfo.meta).toBe(false);
  });
});
