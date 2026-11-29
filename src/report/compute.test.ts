import { describe, expect, it } from 'vitest';
import { minutesToHHMM, type Entry } from '../entries/model';
import { MANGS } from '../config';
import {
  EDITABLE_META_KEYS,
  EDITABLE_META_LABEL,
  EMPTY_META,
  FREE_GATE_FORMULA_START_DATE,
  META_LABEL,
  buildMatrix,
  computeFreeGate,
  emptyMatrix,
  hasSplitRevenue,
  legacySheetsPayload,
  lineTotal,
  matrixTotal,
  reportMetrics,
  resolveFreeGate,
  resolveTotalRevenue,
} from './compute';

function entry(p: Partial<Entry>): Entry {
  return {
    id: 'x',
    date: '2026-11-03',
    slotId: '1000',
    mang: 1,
    lines: {},
    status: 'approved',
    createdBy: 'u',
    createdByName: 'NV',
    createdAt: null,
    clientCreatedAt: 0,
    pendingSync: false,
    ...p,
  };
}

const entries: Entry[] = [
  entry({ slotId: '1000', mang: 1, lines: { line1: { single: 10, double: 5 }, line2: { single: 2, double: 0 } } }),
  entry({ slotId: '1000', mang: 1, lines: { line1: { single: 1, double: 1 }, line2: { single: 0, double: 0 } } }),
  entry({ slotId: '1100', mang: 2, lines: { line3: { single: 4, double: 4 }, line4: { single: 0, double: 2 } } }),
  entry({ slotId: '1200', mang: 3, lines: { line5: { single: 3, double: 0 }, line6: { single: 0, double: 1 } } }),
  entry({ slotId: '1200', mang: 3, status: 'pending', lines: { line5: { single: 99, double: 0 }, line6: { single: 0, double: 0 } } }),
  entry({ slotId: '1300', mang: 1, status: 'rejected', lines: { line1: { single: 50, double: 0 }, line2: { single: 0, double: 0 } } }),
];

const approvedOnly = (s: Entry['status']) => s === 'approved';

describe('buildMatrix', () => {
  it('adds up phiếu per slot and line, cumulative', () => {
    const m = buildMatrix(entries, approvedOnly);
    expect(m['1000'].line1).toEqual({ single: 11, double: 6, rides: 17, passengers: 23 });
    expect(m['1000'].line2.rides).toBe(2);
    expect(m['1100'].line4).toEqual({ single: 0, double: 2, rides: 2, passengers: 4 });
  });
  it('leaves out pending / rejected when asked', () => {
    const m = buildMatrix(entries, approvedOnly);
    expect(m['1200'].line5.single).toBe(3);
    expect(m['1300'].line1.rides).toBe(0);
    const withPending = buildMatrix(entries, (s) => s === 'approved' || s === 'pending');
    expect(withPending['1200'].line5.single).toBe(102);
  });
  it('totals by line and overall', () => {
    const m = buildMatrix(entries, approvedOnly);
    expect(lineTotal(m, 'line1').rides).toBe(17);
    expect(matrixTotal(m).rides).toBe(17 + 2 + 8 + 2 + 3 + 1);
  });
});

describe('reportMetrics (same formulas as the old app)', () => {
  const m = buildMatrix(entries, approvedOnly);
  it('per máng totals and run time', () => {
    const r = reportMetrics(m, EMPTY_META, { 1: { openTime: '08:30', closeTime: '18:30', pausedMinutes: 30 } });
    expect(r.mangs[0]!.totals.rides).toBe(19);
    expect(r.mangs[0]!.runMinutes).toBe(570);
    expect(r.mangs[1]!.runMinutes).toBeNull();
  });
  it('conversion = máng passengers / cable car visitors', () => {
    const r = reportMetrics(m, { ...EMPTY_META, cableCarVisitors: 100 }, {});
    expect(r.total.passengers).toBe(23 + 2 + 12 + 4 + 3 + 2);
    expect(r.conversionRate).toBeCloseTo(46);
    expect(reportMetrics(m, EMPTY_META, {}).conversionRate).toBeNull();
  });
  it('peak average = rides in 11h–15h slots / 4', () => {
    // 1100: 8+2 = 10, 1200: 3+1 = 4, 1300: 0, 1400: 0
    expect(reportMetrics(m, EMPTY_META, {}).peakAvgRides).toBe(4);
  });
});

describe('computeFreeGate & resolveFreeGate', () => {
  it('calculates khách chơi máng - cổng tính phí when paidGate > 0', () => {
    expect(computeFreeGate(4351, 4220)).toBe(131);
    expect(computeFreeGate(1000, 1000)).toBe(0);
    expect(computeFreeGate(1000, 1200)).toBe(0); // không âm
    expect(computeFreeGate(0, 0)).toBe(0);
  });

  it('applies formula starting from 12/02/2026 and preserves Drive values when paidGate is missing', () => {
    expect(FREE_GATE_FORMULA_START_DATE).toBe('2026-02-12');
    // Trước 12/02/2026 (ví dụ 10/02/2026): không áp dụng công thức, giữ nguyên số gốc (0)
    expect(resolveFreeGate(5405, 5000, 0, '2026-02-10')).toBe(0);
    // Từ 12/02/2026 trở đi: khi có Khách tính phí -> Khách chơi máng - Khách tính phí
    expect(resolveFreeGate(5470, 5100, 0, '2026-02-12')).toBe(370);
    // 10/07/2026: Khách chơi máng = 10.054, Khách tính phí = 0 (đang thiếu), Khách miễn phí trên Drive = 669
    expect(resolveFreeGate(10054, 0, 669, '2026-07-10')).toBe(669);
    // 07/09/2026: Khách chơi máng = 6.832, Khách tính phí = 0 (đang thiếu), Khách miễn phí trên Drive = 361
    expect(resolveFreeGate(6832, 0, 361, '2026-09-07')).toBe(361);
    // 01/01/2026: Khách chơi máng = 6.012, Khách tính phí = 0, Khách miễn phí trên Drive = 0
    expect(resolveFreeGate(6012, 0, 0, '2026-01-01')).toBe(0);
    // 08/09/2026: Khách chơi máng = 5.867, Khách tính phí = 5.769 -> Khách miễn phí = 98
    expect(resolveFreeGate(5867, 5769, 98, '2026-09-08')).toBe(98);
  });
});

describe('MANGS branding configuration', () => {
  it('configures brand colors and indicator dots matching identity (AC3 is #D71920)', () => {
    expect(MANGS).toHaveLength(3);
    const [ac1, ac2, ac3] = MANGS;
    expect(ac1.dot).toBe('#10B981');
    expect(ac2.dot).toBe('#0EA5E9');
    expect(ac3.dot).toBe('#D71920');
  });
});

describe('legacySheetsPayload', () => {
  it('keeps the old Apps Script shape', () => {
    const m = buildMatrix(entries, approvedOnly);
    const p = legacySheetsPayload('2026-11-03', m, EMPTY_META, {}, true);
    expect(p.action).toBe('syncDailyReport6Line');
    expect(p.report.hourSlots).toHaveLength(10);
    expect(p.report.hourSlots[1]).toMatchObject({
      timeSlot: '10:00 - 11:00',
      mang1: { line1: { singleCarts: 11, doubleCarts: 6 } },
    });
    expect(p.metrics.mang1Summary.mangName).toBe('Alpine Coaster 1 (Line 1, Line 2)');
    expect(p.metrics.mang1Summary.openTime).toBe('00:00');
    expect(p.report.status).toBe('closed');
  });
});

describe('R2: reportMetrics Dừng vận hành & Giờ chạy Máng business rules', () => {
  const m = emptyMatrix();

  it('computes Giờ chạy Máng = close - open - Dừng vận hành (HH:mm) across all categories and line scopes', () => {
    const r = reportMetrics(m, EMPTY_META, {
      // Máng 1: 08:45–18:30 (585m). 1-line Bảo trì (30m) + 1-line Lỗi kỹ thuật (20m) NOT subtracted; 2-line Bảo trì (15m) + Sự cố KH (10m) subtracted -> 585 - 25 = 560m (09:20)
      1: {
        openTime: '08:45',
        closeTime: '18:30',
        pausedMinutes: 25,
        pauseLogs: [
          { id: '1', category: 'maintenance', lineScope: 'line1', startTime: '09:00', endTime: '09:30', durationMinutes: 30, note: '' },
          { id: '2', category: 'technical', lineScope: 'line2', startTime: '10:00', endTime: '10:20', durationMinutes: 20, note: '' },
          { id: '3', category: 'maintenance', lineScope: 'both', startTime: '11:00', endTime: '11:15', durationMinutes: 15, note: '' },
          { id: '4', category: 'customer', startTime: '12:00', endTime: '12:10', durationMinutes: 10, note: '' },
        ],
      },
      // Máng 2: 08:30–17:00 (510m). Dông sét (20m) + Sương mù (15m) + Mưa lớn (25m) -> 510 - 60 = 450m (07:30)
      2: {
        openTime: '08:30',
        closeTime: '17:00',
        pausedMinutes: 60,
        pauseLogs: [
          { id: '5', category: 'lightning', startTime: '13:00', endTime: '13:20', durationMinutes: 20, note: '' },
          { id: '6', category: 'fog', startTime: '14:00', endTime: '14:15', durationMinutes: 15, note: '' },
          { id: '7', category: 'rain', startTime: '15:00', endTime: '15:25', durationMinutes: 25, note: '' },
        ],
      },
      // Máng 3: 10:00–19:00 (540m). 2-line Lỗi kỹ thuật (40m) overlapping Mưa lớn (10:10-10:30, 20m) -> union 40m -> 540 - 40 = 500m (08:20)
      3: {
        openTime: '10:00',
        closeTime: '19:00',
        pausedMinutes: 40,
        pauseLogs: [
          { id: '8', category: 'technical', lineScope: 'both', startTime: '10:05', endTime: '10:45', durationMinutes: 40, note: '' },
          { id: '9', category: 'rain', startTime: '10:10', endTime: '10:30', durationMinutes: 20, note: '' },
        ],
      },
    });

    expect(minutesToHHMM(r.mangs[0]!.runMinutes)).toBe('09:20');
    expect(minutesToHHMM(r.mangs[1]!.runMinutes)).toBe('07:30');
    expect(minutesToHHMM(r.mangs[2]!.runMinutes)).toBe('08:20');
  });

  it('uses pausedMinutes fallback only when pauseLogs is undefined, not when pauseLogs is []', () => {
    const r = reportMetrics(m, EMPTY_META, {
      1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 30 },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 30, pauseLogs: [] },
    });

    expect(minutesToHHMM(r.mangs[0]!.runMinutes)).toBe('08:00');
    expect(minutesToHHMM(r.mangs[1]!.runMinutes)).toBe('08:30');
  });
});

describe('F1: split revenue helpers & DayMeta compatibility', () => {
  it('hasSplitRevenue returns true iff at least one split chute field is a finite number', () => {
    expect(hasSplitRevenue(undefined)).toBe(false);
    expect(hasSplitRevenue(null)).toBe(false);
    expect(hasSplitRevenue({})).toBe(false);
    expect(hasSplitRevenue(EMPTY_META)).toBe(false);
    expect(hasSplitRevenue({ ...EMPTY_META, counterRevenue: 122_290_000 })).toBe(false);

    expect(hasSplitRevenue({ mang1Revenue: 0 })).toBe(true);
    expect(hasSplitRevenue({ mang2Revenue: 31_605_000 })).toBe(true);
    expect(hasSplitRevenue({ mang3Revenue: 100_000_000 })).toBe(true);
    expect(hasSplitRevenue({ mang1Revenue: NaN, mang2Revenue: Infinity, mang3Revenue: -Infinity })).toBe(false);
    expect(hasSplitRevenue({ mang1Revenue: NaN, mang3Revenue: 50_000_000 })).toBe(true);
  });

  it('resolveTotalRevenue sums split revenues when present, and falls back to counterRevenue otherwise', () => {
    expect(resolveTotalRevenue(undefined)).toBe(0);
    expect(resolveTotalRevenue(null)).toBe(0);
    expect(resolveTotalRevenue(EMPTY_META)).toBe(0);
    expect(resolveTotalRevenue({ ...EMPTY_META, counterRevenue: 122_290_000 })).toBe(122_290_000);

    // Split Máng 1 + Máng 3 overrides stale/zero counterRevenue
    expect(
      resolveTotalRevenue({
        ...EMPTY_META,
        counterRevenue: 0,
        mang1Revenue: 231_540_000,
        mang3Revenue: 236_310_000,
      }),
    ).toBe(467_850_000);

    // Historical Máng 2 included in 3-chute sum (e.g. 2026-10-11 pattern)
    expect(
      resolveTotalRevenue({
        ...EMPTY_META,
        mang1Revenue: 100_000_000,
        mang2Revenue: 31_605_000,
        mang3Revenue: 120_000_000,
      }),
    ).toBe(251_605_000);

    // Explicit split zeros take precedence over stale legacy counterRevenue
    expect(
      resolveTotalRevenue({
        ...EMPTY_META,
        counterRevenue: 50_000_000,
        mang1Revenue: 0,
        mang3Revenue: 0,
      }),
    ).toBe(0);

    // Clamping negative and rounding decimal values
    expect(resolveTotalRevenue({ counterRevenue: -5000 })).toBe(0);
    expect(resolveTotalRevenue({ mang1Revenue: -100, mang3Revenue: 1000.6 })).toBe(1001);
  });

  it('decouples EDITABLE_META_KEYS/LABEL from 5-key META_LABEL for exporters backward compatibility', () => {
    expect(EDITABLE_META_KEYS).toEqual([
      'cableCarVisitors',
      'paidGateVisitors',
      'freeGateVisitors',
      'nightComboVisitors',
      'mang1Revenue',
      'mang3Revenue',
    ]);
    expect(EDITABLE_META_LABEL.mang1Revenue).toBe('Doanh thu Máng 1');
    expect(EDITABLE_META_LABEL.mang3Revenue).toBe('Doanh thu Máng 3');
    expect(Object.keys(META_LABEL)).toEqual([
      'cableCarVisitors',
      'paidGateVisitors',
      'freeGateVisitors',
      'nightComboVisitors',
      'counterRevenue',
    ]);
  });

  it('legacySheetsPayload resolves counterRevenue from split fields while preserving split properties', () => {
    const m = emptyMatrix();
    const p = legacySheetsPayload(
      '2026-11-10',
      m,
      { ...EMPTY_META, counterRevenue: 0, mang1Revenue: 100_000_000, mang3Revenue: 50_000_000 },
      {},
      false,
    );
    expect(p.report.counterRevenue).toBe(150_000_000);
    expect(p.report.mang1Revenue).toBe(100_000_000);
    expect(p.report.mang3Revenue).toBe(50_000_000);
  });
});
