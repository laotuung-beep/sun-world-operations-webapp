export interface ExportDateRange {
  fromDate: string;
  toDate: string;
}

export type ExportRangeValidationResult =
  | { valid: true }
  | { valid: false; error: string };

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDateKey(value: string): boolean {
  const m = value.match(ISO_DATE_RE);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function validateExportDateRange(input: {
  fullExport: boolean;
  fromDate: string;
  toDate: string;
}): ExportRangeValidationResult {
  if (input.fullExport) {
    return { valid: true };
  }
  const fromDate = input.fromDate.trim();
  const toDate = input.toDate.trim();
  if (!fromDate || !toDate) {
    return {
      valid: false,
      error: 'Vui lòng chọn đầy đủ Từ ngày và Đến ngày.',
    };
  }
  if (!isValidIsoDateKey(fromDate) || !isValidIsoDateKey(toDate)) {
    return {
      valid: false,
      error: 'Ngày không hợp lệ. Vui lòng chọn đúng định dạng ngày.',
    };
  }
  if (fromDate > toDate) {
    return {
      valid: false,
      error: 'Từ ngày không được lớn hơn Đến ngày.',
    };
  }
  return { valid: true };
}

/**
 * Liệt kê tất cả các ngày theo lịch (YYYY-MM-DD) từ fromDate đến toDate (bao gồm cả 2 đầu mút),
 * dùng phép cộng UTC thuần để tránh lệch múi giờ / DST.
 */
export function eachDateKeyInRange(fromDate: string, toDate: string): string[] {
  if (!isValidIsoDateKey(fromDate) || !isValidIsoDateKey(toDate) || fromDate > toDate) {
    return [];
  }
  const [y1, m1, d1] = fromDate.split('-').map(Number);
  const [y2, m2, d2] = toDate.split('-').map(Number);
  let cur = Date.UTC(y1!, m1! - 1, d1!);
  const end = Date.UTC(y2!, m2! - 1, d2!);
  const out: string[] = [];
  while (cur <= end) {
    out.push(new Date(cur).toISOString().slice(0, 10));
    cur += 86_400_000;
  }
  return out;
}

export function buildExportFileName(range?: ExportDateRange): string {
  if (!range || !isValidIsoDateKey(range.fromDate) || !isValidIsoDateKey(range.toDate)) {
    return 'Bao_Cao_van_hanh_Mang_Truot.xlsx';
  }
  return `Bao_Cao_van_hanh_Mang_Truot_${range.fromDate}_den_${range.toDate}.xlsx`;
}
