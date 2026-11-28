import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, CalendarRange, Download, LoaderCircle, X } from 'lucide-react';
import { validateExportDateRange } from '../../../report/exportRange';

export interface ExportReportSelection {
  fullExport: boolean;
  fromDate: string;
  toDate: string;
}

export interface ExportReportModalProps {
  open: boolean;
  defaultDate: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (selection: ExportReportSelection) => void | Promise<void>;
}

function defaultFromDate(dateStr: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return `${dateStr.slice(0, 8)}01`;
  }
  return dateStr;
}

export function ExportReportModal({
  open,
  defaultDate,
  busy,
  onClose,
  onConfirm,
}: ExportReportModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fromInputRef = useRef<HTMLInputElement>(null);
  const pressedOutsideRef = useRef(false);

  const titleId = useId();
  const fullId = useId();
  const fromId = useId();
  const toId = useId();
  const errorId = useId();

  const [fullExport, setFullExport] = useState(false);
  const [fromDate, setFromDate] = useState(() => defaultFromDate(defaultDate));
  const [toDate, setToDate] = useState(() => defaultDate);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      setFullExport(false);
      setFromDate(defaultFromDate(defaultDate));
      setToDate(defaultDate);
      setError(null);
      setTouched(false);
      if (!dlg.open) {
        dlg.showModal();
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open, defaultDate]);

  const isOutsideDialogBox = (clientX: number, clientY: number, dlg: HTMLDialogElement) => {
    const r = dlg.getBoundingClientRect();
    return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom;
  };

  const handleToggleFullExport = (checked: boolean) => {
    setFullExport(checked);
    setError(null);
  };

  const runFieldValidation = (nextFull: boolean, nextFrom: string, nextTo: string) => {
    const res = validateExportDateRange({
      fullExport: nextFull,
      fromDate: nextFrom,
      toDate: nextTo,
    });
    setError(res.valid ? null : res.error);
    return res.valid;
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    setTouched(true);
    const check = validateExportDateRange({ fullExport, fromDate, toDate });
    if (!check.valid) {
      setError(check.error);
      if (!fullExport) {
        fromInputRef.current?.focus();
      }
      return;
    }
    setError(null);
    void onConfirm({ fullExport, fromDate: fromDate.trim(), toDate: toDate.trim() });
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: busy ? 'none' : 'any' } as Record<string, unknown>)}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      onPointerDown={(e) => {
        const dlg = dialogRef.current;
        if (!dlg || busy || e.target !== dlg) {
          pressedOutsideRef.current = false;
          return;
        }
        pressedOutsideRef.current = isOutsideDialogBox(e.clientX, e.clientY, dlg);
      }}
      onPointerUp={(e) => {
        if ('closedBy' in HTMLDialogElement.prototype) return;
        const dlg = dialogRef.current;
        if (!dlg || busy || !pressedOutsideRef.current) return;
        pressedOutsideRef.current = false;
        if (e.target === dlg && isOutsideDialogBox(e.clientX, e.clientY, dlg)) {
          dlg.close();
        }
      }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-2xl bg-white p-0 text-slate-900 shadow-2xl border border-slate-200 overflow-hidden"
    >
      <div className="flex flex-col">
        <div className="px-4 py-3.5 bg-emerald-50/90 border-b border-emerald-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <CalendarRange className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h1 id={titleId} className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                Xuất Báo cáo vận hành
              </h1>
              <p className="text-[11px] font-medium text-emerald-800">
                Chọn khung thời gian hoặc xuất toàn bộ dữ liệu (.xlsx)
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => dialogRef.current?.close()}
            aria-label="Đóng hộp thoại Xuất Báo cáo"
            className="w-8 h-8 rounded-lg bg-white hover:bg-slate-50 border border-emerald-200 flex items-center justify-center text-slate-600 hover:text-slate-900 transition shrink-0 cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={fromId} className="text-xs font-bold text-slate-700">
                Từ ngày
              </label>
              <input
                ref={fromInputRef}
                id={fromId}
                name="fromDate"
                type="date"
                value={fromDate}
                disabled={fullExport || busy}
                required={!fullExport}
                autoFocus={!fullExport}
                aria-invalid={Boolean(error && !fullExport)}
                aria-describedby={error ? errorId : undefined}
                onChange={(e) => {
                  const val = e.target.value;
                  setFromDate(val);
                  if (error) setError(null);
                }}
                onBlur={() => {
                  if (touched) runFieldValidation(fullExport, fromDate, toDate);
                }}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={toId} className="text-xs font-bold text-slate-700">
                Đến ngày
              </label>
              <input
                id={toId}
                name="toDate"
                type="date"
                value={toDate}
                disabled={fullExport || busy}
                required={!fullExport}
                aria-invalid={Boolean(error && !fullExport)}
                aria-describedby={error ? errorId : undefined}
                onChange={(e) => {
                  const val = e.target.value;
                  setToDate(val);
                  if (error) setError(null);
                }}
                onBlur={() => {
                  if (touched || (fromDate && toDate && fromDate > toDate)) {
                    setTouched(true);
                    runFieldValidation(fullExport, fromDate, toDate);
                  }
                }}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 flex items-center gap-2.5">
            <input
              id={fullId}
              name="fullExport"
              type="checkbox"
              checked={fullExport}
              disabled={busy}
              onChange={(e) => handleToggleFullExport(e.target.checked)}
              className="w-4 h-4 accent-emerald-600 rounded cursor-pointer"
            />
            <label htmlFor={fullId} className="text-xs sm:text-sm font-semibold text-slate-800 cursor-pointer select-none">
              Xuất toàn bộ dữ liệu (tất cả các ngày lịch sử)
            </label>
          </div>

          {error && (
            <div
              id={errorId}
              role="alert"
              aria-live="polite"
              className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => dialogRef.current?.close()}
              className="min-h-[42px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-bold text-slate-700 cursor-pointer disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-xs active:scale-[0.98] transition cursor-pointer disabled:opacity-60"
            >
              {busy ? (
                <LoaderCircle className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4" aria-hidden="true" />
              )}
              <span>Xuất Báo cáo</span>
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
