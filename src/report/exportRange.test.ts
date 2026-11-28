import { describe, expect, it } from 'vitest';
import {
  buildExportFileName,
  eachDateKeyInRange,
  isValidIsoDateKey,
  validateExportDateRange,
} from './exportRange';

describe('exportRange helpers (R2)', () => {
  it('validates ISO calendar dates strictly', () => {
    expect(isValidIsoDateKey('2026-11-06')).toBe(true);
    expect(isValidIsoDateKey('2026-02-28')).toBe(true);
    expect(isValidIsoDateKey('2024-02-29')).toBe(true);
    expect(isValidIsoDateKey('2026-02-29')).toBe(false);
    expect(isValidIsoDateKey('2026-13-01')).toBe(false);
    expect(isValidIsoDateKey('06/11/2026')).toBe(false);
    expect(isValidIsoDateKey('')).toBe(false);
  });

  it('validateExportDateRange rejects missing or inverted dates and accepts valid ranges or fullExport', () => {
    expect(validateExportDateRange({ fullExport: true, fromDate: '', toDate: '' })).toEqual({ valid: true });
    expect(validateExportDateRange({ fullExport: true, fromDate: '2026-11-10', toDate: '2026-11-01' })).toEqual({
      valid: true,
    });

    const missing = validateExportDateRange({ fullExport: false, fromDate: '', toDate: '2026-11-10' });
    expect(missing.valid).toBe(false);

    const inverted = validateExportDateRange({
      fullExport: false,
      fromDate: '2026-11-15',
      toDate: '2026-11-10',
    });
    expect(inverted.valid).toBe(false);
    if (!inverted.valid) {
      expect(inverted.error).toContain('Từ ngày');
    }

    expect(
      validateExportDateRange({ fullExport: false, fromDate: '2026-11-10', toDate: '2026-11-10' }),
    ).toEqual({ valid: true });
    expect(
      validateExportDateRange({ fullExport: false, fromDate: '2026-11-01', toDate: '2026-11-10' }),
    ).toEqual({ valid: true });
  });

  it('eachDateKeyInRange enumerates inclusive calendar dates across month/year boundaries without DST drift', () => {
    expect(eachDateKeyInRange('2026-11-10', '2026-11-09')).toEqual([]);
    expect(eachDateKeyInRange('2026-11-10', '2026-11-10')).toEqual(['2026-11-10']);
    expect(eachDateKeyInRange('2026-02-27', '2026-03-02')).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
    expect(eachDateKeyInRange('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });

  it('buildExportFileName returns default name for full export and date-suffixed name for range', () => {
    expect(buildExportFileName()).toBe('Bao_Cao_van_hanh_Mang_Truot.xlsx');
    expect(buildExportFileName({ fromDate: '2026-11-01', toDate: '2026-11-10' })).toBe(
      'Bao_Cao_van_hanh_Mang_Truot_2026-11-01_den_2026-11-10.xlsx',
    );
  });
});
