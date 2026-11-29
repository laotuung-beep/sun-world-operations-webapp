import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_META, type DayMeta } from '../../../report/compute';
import type { DayInfo } from '../../../report/api';

const { useDayMock, useSchedulesMock, useDayEntriesMock } = vi.hoisted(() => ({
  useDayMock: vi.fn<(date: string) => DayInfo | null>(),
  useSchedulesMock: vi.fn(() => ({})),
  useDayEntriesMock: vi.fn(() => ({ entries: [] })),
}));

vi.mock('../../../auth/AuthProvider', () => ({
  useAuth: () => ({ access: { kind: 'superadmin' } }),
  useActor: () => ({ uid: 'admin', name: 'Admin' }),
}));

vi.mock('../../../auth/access', () => ({
  canManageUsers: () => true,
  canReopenDay: () => true,
}));

vi.mock('../../../entries/api', () => ({
  useDayEntries: useDayEntriesMock,
  writeErrorMessage: (e: unknown) => String(e),
}));

vi.mock('../../../report/api', () => ({
  saveMeta: vi.fn(async () => undefined),
  setDayClosed: vi.fn(async () => undefined),
  syncDayToGoogleDrive: vi.fn(async () => true),
  useDay: useDayMock,
  useSchedules: useSchedulesMock,
  useSheetsWebhook: () => '',
}));

import { RevenueHeroCard } from './RevenueHeroCard';
import { useGrowthRates } from './useGrowthRates';
import { ReportScreen } from '../ReportScreen';

function GrowthRatesProbe(props: {
  date: string;
  currentRevenue: number;
  currentPassengers: number;
  currentConversionRate: number;
}) {
  const res = useGrowthRates(props);
  return React.createElement('pre', null, JSON.stringify(res));
}

describe('F4: RevenueHeroCard & useGrowthRates', () => {
  beforeEach(() => {
    useDayMock.mockReset();
    useSchedulesMock.mockReset();
    useDayEntriesMock.mockReset();
    useSchedulesMock.mockReturnValue({});
    useDayEntriesMock.mockReturnValue({ entries: [] });
  });

  it('RevenueHeroCard displays formatted total revenue without per-chute breakdown', () => {
    const html = renderToStaticMarkup(
      React.createElement(RevenueHeroCard, {
        revenue: 467_850_000,
        growth: { rate: 10, formatted: '+10.0%', direction: 'up', isAvailable: true },
      }),
    );

    expect(html).toContain('DOANH THU');
    expect(html).toContain('467.850.000');
    expect(html).toContain('VNĐ');
    expect(html).not.toContain('Máng 1');
    expect(html).not.toContain('Máng 2');
    expect(html).not.toContain('Máng 3');
  });

  it('useGrowthRates resolves previous day revenue via resolveTotalRevenue (split sum, 3-chute with Máng 2, and legacy fallback)', () => {
    // Previous day has split revenue with stale counterRevenue: 0 -> 100M + 100M = 200M -> +25.0%
    useDayMock.mockReturnValue({
      meta: {
        ...EMPTY_META,
        counterRevenue: 0,
        mang1Revenue: 100_000_000,
        mang3Revenue: 100_000_000,
      },
      closed: true,
    });

    const splitHtml = renderToStaticMarkup(
      React.createElement(GrowthRatesProbe, {
        date: '2026-11-27',
        currentRevenue: 250_000_000,
        currentPassengers: 2000,
        currentConversionRate: 50,
      }),
    );
    expect(useDayMock).toHaveBeenCalledWith('2026-11-26');
    expect(splitHtml).toContain('+25.0%');

    // Previous day has historical mang2Revenue included (100M + 50M + 50M = 200M) -> -10.0%
    useDayMock.mockReturnValue({
      meta: {
        ...EMPTY_META,
        counterRevenue: 0,
        mang1Revenue: 100_000_000,
        mang2Revenue: 50_000_000,
        mang3Revenue: 50_000_000,
      },
      closed: true,
    });
    const m2Html = renderToStaticMarkup(
      React.createElement(GrowthRatesProbe, {
        date: '2026-10-12',
        currentRevenue: 180_000_000,
        currentPassengers: 2000,
        currentConversionRate: 50,
      }),
    );
    expect(m2Html).toContain('-10.0%');

    // Legacy unsplit previous day falls back to counterRevenue
    useDayMock.mockReturnValue({
      meta: {
        ...EMPTY_META,
        counterRevenue: 200_000_000,
      },
      closed: true,
    });
    const legacyHtml = renderToStaticMarkup(
      React.createElement(GrowthRatesProbe, {
        date: '2026-11-08',
        currentRevenue: 220_000_000,
        currentPassengers: 2000,
        currentConversionRate: 50,
      }),
    );
    expect(legacyHtml).toContain('+10.0%');
  });
});

describe('F4: ReportScreen total-only operational display', () => {
  beforeEach(() => {
    useDayMock.mockReset();
    useSchedulesMock.mockReset();
    useDayEntriesMock.mockReset();
    useSchedulesMock.mockReturnValue({});
    useDayEntriesMock.mockReturnValue({ entries: [] });
  });

  it('renders resolved total revenue for split day (even when counterRevenue is 0) and shows ZERO per-chute revenue', () => {
    const splitMeta: DayMeta = {
      cableCarVisitors: 5000,
      paidGateVisitors: 3000,
      freeGateVisitors: 100,
      nightComboVisitors: 20,
      counterRevenue: 0,
      mang1Revenue: 231_540_000,
      mang3Revenue: 236_310_000,
    };
    const prevMeta: DayMeta = {
      ...EMPTY_META,
      mang1Revenue: 150_000_000,
      mang3Revenue: 150_000_000,
      counterRevenue: 300_000_000,
    };

    useDayMock.mockImplementation((d: string) => {
      if (d === '2026-11-27') return { meta: splitMeta, closed: false };
      if (d === '2026-11-26') return { meta: prevMeta, closed: true };
      return null;
    });

    const html = renderToStaticMarkup(
      React.createElement(ReportScreen, { date: '2026-11-27' }),
    );

    // Total revenue displayed = 231,540,000 + 236,310,000 = 467,850,000
    expect(html).toContain('467.850.000');
    // Growth vs 300,000,000 = +56.0%
    expect(html).toContain('+56.0%');
    // Zero per-chute revenue breakdown anywhere in ReportScreen HTML
    expect(html).not.toContain('231.540.000');
    expect(html).not.toContain('236.310.000');
    expect(html).not.toContain('Doanh thu Máng 1');
    expect(html).not.toContain('Doanh thu Máng 2');
    expect(html).not.toContain('Doanh thu Máng 3');
  });

  it('falls back to legacy counterRevenue on unsplit days', () => {
    const legacyMeta: DayMeta = {
      ...EMPTY_META,
      cableCarVisitors: 5200,
      paidGateVisitors: 1750,
      freeGateVisitors: 97,
      counterRevenue: 122_290_000,
    };

    useDayMock.mockImplementation((d: string) => {
      if (d === '2026-11-06') return { meta: legacyMeta, closed: true };
      return null;
    });

    const html = renderToStaticMarkup(
      React.createElement(ReportScreen, { date: '2026-11-06' }),
    );

    expect(html).toContain('122.290.000');
    expect(html).not.toContain('Doanh thu Máng 1');
    expect(html).not.toContain('Doanh thu Máng 3');
  });
});
