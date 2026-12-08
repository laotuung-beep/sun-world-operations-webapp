import { LINE_LABEL, MANGS, TIME_SLOTS, mangById } from '../config';
import { STATUS_LABEL, formatDuration, linesTotals, sortNewestFirst, sumPauseRecordsMinutes, type Entry } from '../entries/model';
import { clockVN } from '../time';
import { ALL_LINES, META_LABEL, resolveTotalRevenue, sumLines, type DayMeta, type Matrix, type ReportMetrics, type Schedules } from './compute';
import {
  DRIVE_FILE_NAME,
  filterWorkbookByDateRange,
  reconcileClosedDaysWithoutCounterRevenue,
  upsertDayIntoExcelWorkbook,
  type DaySyncPayload,
} from './driveWorkbook';
import {
  buildExportFileName,
  validateExportDateRange,
  type ExportDateRange,
} from './exportRange';

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Xuất báo cáo chuẩn 3 Sheet (MA TRẬN GIỜ, Báo Cáo Tổng Hợp, Thời gian vận hành)
 * đồng bộ 100% với file Bao_Cao_van_hanh_Mang_Truot.xlsx trên Google Drive (Folder Web App VHMT).
 */
export async function exportExcel(opts: {
  date: string;
  matrix: Matrix;
  metrics: ReportMetrics;
  meta: DayMeta;
  schedules?: Schedules;
  entries: Entry[];
  closed: boolean;
  allDaysPayloads?: DaySyncPayload[];
  dateRange?: ExportDateRange;
  fullExport?: boolean;
}): Promise<{ fileName: string }> {
  const isRanged = Boolean(opts.dateRange && !opts.fullExport);
  if (isRanged && opts.dateRange) {
    const check = validateExportDateRange({
      fullExport: false,
      fromDate: opts.dateRange.fromDate,
      toDate: opts.dateRange.toDate,
    });
    if (!check.valid) {
      throw new Error(check.error);
    }
  }

  const fileName = isRanged ? buildExportFileName(opts.dateRange) : buildExportFileName();
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Vận Hành Máng Trượt';

  let loadedMaster = false;
  try {
    const res = await fetch(`/${DRIVE_FILE_NAME}`, { cache: 'no-store' });
    if (res.ok) {
      const arrayBuf = await res.arrayBuffer();
      await wb.xlsx.load(arrayBuf);
      loadedMaster = true;
    }
  } catch {
    loadedMaster = false;
  }

  if (loadedMaster) {
    if (opts.allDaysPayloads && opts.allDaysPayloads.length > 0) {
      const filtered = isRanged && opts.dateRange
        ? opts.allDaysPayloads.filter(
            (p) => p.date >= opts.dateRange!.fromDate && p.date <= opts.dateRange!.toDate,
          )
        : opts.allDaysPayloads;
      const sorted = [...filtered].sort((a, b) => a.date.localeCompare(b.date));
      for (const p of sorted) {
        upsertDayIntoExcelWorkbook(wb, p, { preserveHistorical: true });
      }
      if (isRanged && opts.dateRange) {
        reconcileClosedDaysWithoutCounterRevenue(wb, {
          fromDate: opts.dateRange.fromDate,
          toDate: opts.dateRange.toDate,
          fillMissingDates: true,
        });
        filterWorkbookByDateRange(wb, opts.dateRange.fromDate, opts.dateRange.toDate);
      } else if (opts.fullExport) {
        reconcileClosedDaysWithoutCounterRevenue(wb, { fillMissingDates: true });
      } else {
        reconcileClosedDaysWithoutCounterRevenue(wb);
      }
    } else if (isRanged && opts.dateRange) {
      if (opts.date >= opts.dateRange.fromDate && opts.date <= opts.dateRange.toDate) {
        const schedulesMap: Schedules = opts.schedules ?? {
          1: opts.metrics.mangs[0]?.schedule,
          2: opts.metrics.mangs[1]?.schedule,
          3: opts.metrics.mangs[2]?.schedule,
        };
        upsertDayIntoExcelWorkbook(
          wb,
          {
            date: opts.date,
            matrix: opts.matrix,
            totalPassengers: opts.metrics.total.passengers,
            meta: opts.meta,
            schedules: schedulesMap,
            closed: opts.closed,
          },
          { preserveHistorical: true },
        );
      }
      reconcileClosedDaysWithoutCounterRevenue(wb, {
        fromDate: opts.dateRange.fromDate,
        toDate: opts.dateRange.toDate,
        fillMissingDates: true,
      });
      filterWorkbookByDateRange(wb, opts.dateRange.fromDate, opts.dateRange.toDate);
    } else {
      const schedulesMap: Schedules = opts.schedules ?? {
        1: opts.metrics.mangs[0]?.schedule,
        2: opts.metrics.mangs[1]?.schedule,
        3: opts.metrics.mangs[2]?.schedule,
      };
      upsertDayIntoExcelWorkbook(
        wb,
        {
          date: opts.date,
          matrix: opts.matrix,
          totalPassengers: opts.metrics.total.passengers,
          meta: opts.meta,
          schedules: schedulesMap,
          closed: opts.closed,
        },
        { preserveHistorical: true },
      );
      if (opts.fullExport) {
        reconcileClosedDaysWithoutCounterRevenue(wb, { fillMissingDates: true });
      }
    }
    const buf = await wb.xlsx.writeBuffer();
    saveBlob(
      new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      fileName,
    );
    return { fileName };
  }

  const bold = { bold: true };
  const ws = wb.addWorksheet('Báo cáo');
  ws.addRow([`BÁO CÁO VẬN HÀNH MÁNG TRƯỢT - ${opts.date.split('-').reverse().join('/')}`]).font = { bold: true, size: 14 };
  ws.addRow([opts.closed ? 'Đã chốt ngày' : 'Chưa chốt ngày - số liệu có thể còn thay đổi']);
  ws.addRow([]);

  ws.addRow(['Tổng khách chơi máng', opts.metrics.total.passengers]).font = bold;
  ws.addRow(['Tổng lượt xe', opts.metrics.total.rides]);
  ws.addRow(['Tỷ lệ chơi / Cáp (%)', opts.metrics.conversionRate === null ? '' : Number(opts.metrics.conversionRate.toFixed(1))]);
  ws.addRow(['TB chuyến / giờ cao điểm (11h-15h)', opts.metrics.peakAvgRides]);
  for (const k of Object.keys(META_LABEL) as (keyof DayMeta)[]) {
    ws.addRow([META_LABEL[k], k === 'counterRevenue' ? resolveTotalRevenue(opts.meta) : opts.meta[k]]);
  }
  ws.addRow([]);

  const counterRevenue = resolveTotalRevenue(opts.meta);
  const hasCounterRevenue = counterRevenue > 0;

  ws.addRow(['Máng', 'Khách', 'Lượt xe', 'Xe đơn', 'Xe đôi', 'Giờ mở', 'Giờ đóng', 'Tạm dừng (phút)', 'Giờ chạy']).font = bold;
  for (const x of opts.metrics.mangs) {
    const actualPaused =
      x.schedule?.pauseLogs !== undefined
        ? sumPauseRecordsMinutes(x.schedule.pauseLogs, x.mang)
        : (x.schedule?.pausedMinutes ?? 0);
    const row = ws.addRow([
      mangById(x.mang).name,
      x.totals.passengers,
      x.totals.rides,
      x.totals.single,
      x.totals.double,
      x.schedule?.openTime ?? '',
      x.schedule?.closeTime ?? '',
      actualPaused,
      !hasCounterRevenue ? 'SLOSE' : x.runMinutes === null ? '' : formatDuration(x.runMinutes),
    ]);
    if (!hasCounterRevenue) {
      const runCell = row.getCell(9);
      runCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFF0000' },
        bgColor: { argb: 'FFFF0000' },
      };
      runCell.font = { italic: true, color: { argb: 'FF212529' } };
      runCell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
  }
  ws.addRow([]);

  ws.addRow(['MA TRẬN GIỜ (lượt xe; đơn/đôi)']).font = bold;
  ws.addRow(['Khung giờ', ...ALL_LINES.map((l) => LINE_LABEL[l]), 'Tổng lượt', 'Tổng khách']).font = bold;
  for (const s of TIME_SLOTS) {
    const row = opts.matrix[s.id];
    const t = sumLines(row);
    ws.addRow([s.label, ...ALL_LINES.map((l) => `${row[l].rides} (${row[l].single}/${row[l].double})`), t.rides, t.passengers]);
  }
  ws.getColumn(1).width = 34;
  for (let c = 2; c <= 9; c++) ws.getColumn(c).width = 13;

  const ws2 = wb.addWorksheet('Phiếu');
  ws2.addRow(['Giờ gửi', 'Khung giờ', 'Máng', ...ALL_LINES.flatMap((l) => [`${LINE_LABEL[l]} đơn`, `${LINE_LABEL[l]} đôi`]), 'Lượt xe', 'Khách', 'Trạng thái', 'Người gửi', 'Người duyệt', 'Lý do trả lại']).font = bold;
  for (const e of sortNewestFirst(opts.entries).reverse()) {
    const t = linesTotals(e.lines);
    ws2.addRow([
      clockVN(e.createdAt ?? new Date(e.clientCreatedAt)),
      TIME_SLOTS.find((s) => s.id === e.slotId)?.label ?? e.slotId,
      MANGS.find((m) => m.id === e.mang)?.short ?? e.mang,
      ...ALL_LINES.flatMap<number | string>((l) => (e.lines[l] ? [e.lines[l]!.single, e.lines[l]!.double] : ['', ''])),
      t.rides,
      t.passengers,
      STATUS_LABEL[e.status],
      e.createdByName,
      e.reviewedByName ?? '',
      e.rejectReason ?? '',
    ]);
  }
  ws2.getColumn(1).width = 9;
  ws2.getColumn(2).width = 15;

  const buf = await wb.xlsx.writeBuffer();
  saveBlob(
    new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    fileName,
  );
  return { fileName };
}

/**
 * Chụp khối báo cáo thành ảnh PNG. Điện thoại: mở bảng chia sẻ (chọn Viber).
 * Máy tính: chép vào clipboard để dán vào Viber; không được thì tải ảnh về.
 *
 * Trên iOS Safari/WebKit, `html-to-image` sao chép `getComputedStyle().cssText` (gồm cả width/height cố định)
 * và hay vẽ khung `<foreignObject>` trước khi font tải xong. Hàm này dựng bản sao ngoài màn hình với độ rộng ổn định,
 * loại bỏ `[data-no-capture]` trước khi đo bố cục, chờ `document.fonts.ready` và chạy một lượt warm-up trên WebKit
 * để chữ và số không bao giờ bị tràn hoặc chồng đè lên nhau.
 */
export async function shareReportImage(node: HTMLElement, date: string): Promise<'shared' | 'copied' | 'downloaded'> {
  const { toBlob, getFontEmbedCSS } = await import('html-to-image');

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3_000))]);
    } catch {
      // Tiếp tục chụp kể cả khi fonts.ready lỗi
    }
  }

  const rectWidth = Math.round(node.getBoundingClientRect?.().width ?? 0);
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
  const captureWidth =
    viewportWidth >= 640
      ? Math.max(600, rectWidth + 32)
      : Math.max(375, viewportWidth > 0 ? Math.min(rectWidth + 24, viewportWidth) : rectWidth + 24);

  // Bọc ngoài với opacity: 0 để không nhấp nháy trên màn hình, trong khi `host` giữ opacity: 1 cho html-to-image
  const outer = document.createElement('div');
  outer.style.position = 'fixed';
  outer.style.top = '0';
  outer.style.left = '0';
  outer.style.width = `${captureWidth}px`;
  outer.style.opacity = '0';
  outer.style.pointerEvents = 'none';
  outer.style.zIndex = '-1';

  const host = document.createElement('div');
  host.style.width = `${captureWidth}px`;
  host.style.padding = '12px';
  host.style.backgroundColor = '#ffffff';
  host.style.boxSizing = 'border-box';
  host.style.setProperty('-webkit-text-size-adjust', '100%');

  const clone = node.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-no-capture]').forEach((el) => el.remove());
  host.appendChild(clone);
  outer.appendChild(host);
  document.body.appendChild(outer);

  let blob: Blob | null = null;
  try {
    let fontEmbedCSS: string | undefined;
    try {
      fontEmbedCSS = await Promise.race([
        getFontEmbedCSS(host),
        new Promise<undefined>((r) => setTimeout(() => r(undefined), 5_000)),
      ]);
    } catch {
      fontEmbedCSS = undefined;
    }

    const captureWidthPx = host.offsetWidth || captureWidth;
    const captureHeightPx = host.offsetHeight || host.scrollHeight;
    const captureOptions = {
      width: captureWidthPx,
      height: captureHeightPx,
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      ...(fontEmbedCSS ? { fontEmbedCSS } : {}),
    };

    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const isAppleWebKit =
      /iPhone|iPad|iPod/i.test(ua) || (/Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua));

    // Trên iOS/Safari WebKit, lượt vẽ đầu tiên giúp giải mã và nạp sẵn @font-face trong SVG foreignObject
    if (isAppleWebKit) {
      await Promise.race([
        toBlob(host, captureOptions),
        new Promise<null>((r) => setTimeout(() => r(null), 8_000)),
      ]).catch(() => null);
    }

    blob = await Promise.race([
      toBlob(host, captureOptions),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Chụp ảnh quá lâu, thử lại.')), 20_000)),
    ]);
  } finally {
    outer.remove();
  }

  if (!blob) throw new Error('Không tạo được ảnh');
  const file = new File([blob], `bao-cao-mang-truot-${date}.png`, { type: 'image/png' });

  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  if (isTouch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: `Báo cáo máng trượt ${date}` });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'shared';
    }
  }
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return 'copied';
    } catch {
      /* rơi xuống tải về */
    }
  }
  saveBlob(blob, file.name);
  return 'downloaded';
}
