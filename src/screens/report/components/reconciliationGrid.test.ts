import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_META, type DayMeta } from '../../../report/compute';

vi.mock('../../../auth/AuthProvider', () => ({
  useActor: () => ({ uid: 'u1', name: 'Tester' }),
}));

vi.mock('../../../entries/api', () => ({
  writeErrorMessage: (e: unknown) => String(e),
}));

vi.mock('../../../report/api', () => ({
  saveMeta: vi.fn(async () => undefined),
}));

import {
  MetaForm,
  ReconciliationGrid,
  parseMetaInputDigits,
  resolveMetaForSave,
} from './ReconciliationGrid';

describe('F3: parseMetaInputDigits & resolveMetaForSave', () => {
  it('strips non-digits, returns 0 on empty, and clamps at 99_999_999_999', () => {
    expect(parseMetaInputDigits('')).toBe(0);
    expect(parseMetaInputDigits('abc')).toBe(0);
    expect(parseMetaInputDigits('123.456.789')).toBe(123_456_789);
    expect(parseMetaInputDigits('999999999999')).toBe(99_999_999_999);
  });

  it('preserves legacy counterRevenue and omits split keys when non-revenue fields are edited on unsplit day', () => {
    const legacyMeta: DayMeta = {
      ...EMPTY_META,
      cableCarVisitors: 5000,
      paidGateVisitors: 1500,
      counterRevenue: 122_290_000,
    };
    const draft: DayMeta = {
      ...legacyMeta,
      cableCarVisitors: 5200,
      paidGateVisitors: 1600,
    };

    const saved = resolveMetaForSave(legacyMeta, draft, 247);
    expect(saved.cableCarVisitors).toBe(5200);
    expect(saved.paidGateVisitors).toBe(1600);
    expect(saved.freeGateVisitors).toBe(247);
    expect(saved.counterRevenue).toBe(122_290_000);
    expect('mang1Revenue' in saved).toBe(false);
    expect('mang2Revenue' in saved).toBe(false);
    expect('mang3Revenue' in saved).toBe(false);
  });

  it('sets partner chute to 0 and computes sum when only Máng 1 (or only Máng 3) is entered', () => {
    const legacyMeta: DayMeta = {
      ...EMPTY_META,
      counterRevenue: 100_000_000,
    };

    const onlyM1 = resolveMetaForSave(legacyMeta, { ...legacyMeta, mang1Revenue: 80_000_000 }, 0);
    expect(onlyM1.mang1Revenue).toBe(80_000_000);
    expect(onlyM1.mang3Revenue).toBe(0);
    expect(onlyM1.counterRevenue).toBe(80_000_000);

    const onlyM3 = resolveMetaForSave(EMPTY_META, { ...EMPTY_META, mang3Revenue: 95_000_000 }, 0);
    expect(onlyM3.mang1Revenue).toBe(0);
    expect(onlyM3.mang3Revenue).toBe(95_000_000);
    expect(onlyM3.counterRevenue).toBe(95_000_000);
  });

  it('persists explicit 0 when user clears a previously saved split chute', () => {
    const existingSplit: DayMeta = {
      ...EMPTY_META,
      mang1Revenue: 80_000_000,
      mang3Revenue: 50_000_000,
      counterRevenue: 130_000_000,
    };
    const clearedM3: DayMeta = {
      ...existingSplit,
      mang3Revenue: 0,
    };

    const saved = resolveMetaForSave(existingSplit, clearedM3, 0);
    expect('mang3Revenue' in saved).toBe(true);
    expect(saved.mang1Revenue).toBe(80_000_000);
    expect(saved.mang3Revenue).toBe(0);
    expect(saved.counterRevenue).toBe(80_000_000);
  });

  it('preserves historical mang2Revenue and includes it in counterRevenue total', () => {
    const oct11Meta: DayMeta = {
      ...EMPTY_META,
      mang1Revenue: 100_000_000,
      mang2Revenue: 31_605_000,
      mang3Revenue: 120_000_000,
      counterRevenue: 251_605_000,
    };
    const editedDraft: DayMeta = {
      ...oct11Meta,
      mang1Revenue: 110_000_000,
    };

    const saved = resolveMetaForSave(oct11Meta, editedDraft, 0);
    expect(saved.mang1Revenue).toBe(110_000_000);
    expect(saved.mang2Revenue).toBe(31_605_000);
    expect(saved.mang3Revenue).toBe(120_000_000);
    expect(saved.counterRevenue).toBe(261_605_000);
  });
});

describe('F3: MetaForm & ReconciliationGrid SSR markup', () => {
  it('renders Doanh thu Máng 1 and Doanh thu Máng 3 inputs and never Doanh thu vé quầy', () => {
    const html = renderToStaticMarkup(
      React.createElement(MetaForm, {
        date: '2026-11-27',
        meta: {
          ...EMPTY_META,
          mang1Revenue: 150_000_000,
          mang3Revenue: 210_000_000,
          counterRevenue: 360_000_000,
        },
        totalPassengers: 4000,
        onDone: () => {},
      }),
    );

    expect(html).toContain('Doanh thu Máng 1');
    expect(html).toContain('Doanh thu Máng 3');
    expect(html).not.toContain('Doanh thu vé quầy');
    expect(html).not.toContain('Doanh thu Máng 2');
    expect(html).toContain('150.000.000');
    expect(html).toContain('210.000.000');
  });

  it('leaves Máng 1 & Máng 3 inputs blank and shows legacy total hint on unsplit legacy dates', () => {
    const html = renderToStaticMarkup(
      React.createElement(MetaForm, {
        date: '2026-11-06',
        meta: {
          ...EMPTY_META,
          cableCarVisitors: 5200,
          paidGateVisitors: 1750,
          counterRevenue: 122_290_000,
        },
        totalPassengers: 1847,
        onDone: () => {},
      }),
    );

    expect(html).toContain('Doanh thu Máng 1');
    expect(html).toContain('Doanh thu Máng 3');
    expect(html).toContain('Tổng doanh thu cũ:');
    expect(html).toContain('122.290.000');
  });

  it('ReconciliationGrid read mode renders only visitor cards without per-chute revenue', () => {
    const html = renderToStaticMarkup(
      React.createElement(ReconciliationGrid, {
        date: '2026-11-27',
        meta: {
          ...EMPTY_META,
          cableCarVisitors: 5000,
          paidGateVisitors: 2000,
          freeGateVisitors: 100,
          nightComboVisitors: 50,
          mang1Revenue: 120_000_000,
          mang3Revenue: 180_000_000,
          counterRevenue: 300_000_000,
        },
        displayTotalPassengers: 2100,
        closed: false,
      }),
    );

    expect(html).toContain('Khách lên cáp');
    expect(html).toContain('Khách tính phí');
    expect(html).toContain('Khách miễn phí');
    expect(html).toContain('Khách combo đêm');
    expect(html).not.toContain('Doanh thu Máng 1');
    expect(html).not.toContain('Doanh thu Máng 3');
    expect(html).not.toContain('120.000.000');
    expect(html).not.toContain('180.000.000');
  });
});
