import { useState } from 'react';
import { CableCar, Gift, LoaderCircle, Moon, Pen, Ticket, X, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useActor } from '../../../auth/AuthProvider';
import { writeErrorMessage } from '../../../entries/api';
import {
  EDITABLE_META_KEYS,
  EDITABLE_META_LABEL,
  FREE_GATE_FORMULA_START_DATE,
  hasSplitRevenue,
  resolveFreeGate,
  resolveTotalRevenue,
  type DayMeta,
} from '../../../report/compute';
import { saveMeta } from '../../../report/api';

const fmt = new Intl.NumberFormat('vi-VN');

const CARDS: { key: 'cableCarVisitors' | 'paidGateVisitors' | 'freeGateVisitors' | 'nightComboVisitors'; label: string; icon: LucideIcon; tone: string }[] = [
  { key: 'cableCarVisitors', label: 'Khách lên cáp', icon: CableCar, tone: 'bg-sky-100 text-sky-700' },
  { key: 'paidGateVisitors', label: 'Khách tính phí', icon: Ticket, tone: 'bg-amber-100 text-amber-700' },
  { key: 'freeGateVisitors', label: 'Khách miễn phí', icon: Gift, tone: 'bg-emerald-100 text-emerald-700' },
  { key: 'nightComboVisitors', label: 'Khách combo đêm', icon: Moon, tone: 'bg-indigo-100 text-indigo-700' },
];

export interface ReconciliationGridProps {
  date: string;
  meta: DayMeta;
  displayTotalPassengers: number;
  closed: boolean;
}

/**
 * ReconciliationGrid:
 * 2x2 grid matching theme park executive audit slip:
 * - Khách lên cáp
 * - Khách tính phí
 * - Khách miễn phí (automatically resolved via resolveFreeGate)
 * - Khách combo đêm
 * Maintains admin button "Chỉnh sửa số liệu" (marked with data-no-capture) to toggle MetaForm.
 */
export function ReconciliationGrid({
  date,
  meta,
  displayTotalPassengers,
  closed,
}: ReconciliationGridProps) {
  const [editMeta, setEditMeta] = useState(false);

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-2xl p-3 sm:p-5 shadow-xs space-y-2.5 sm:space-y-3">
      <div className="flex items-center justify-between gap-2 w-full">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center shrink-0">
            <CableCar className="w-4 h-4 sm:w-[18px] sm:h-[18px]" strokeWidth={2.1} />
          </span>
          <h2 className="text-[0.75rem] sm:text-sm font-bold tracking-normal sm:tracking-wide uppercase text-[#20242B] leading-[1.3]">
            ĐỐI SOÁT CÁP TREO &amp; CỔNG
          </h2>
        </div>
        {!closed && (
          <button
            type="button"
            data-no-capture
            onClick={() => setEditMeta((v) => !v)}
            className="text-[0.6875rem] sm:text-xs font-semibold px-2 sm:px-3 py-1 sm:py-1.5 rounded-xl whitespace-nowrap shrink-0 border border-[#E5E7EB] bg-white hover:bg-[#F5F6F8] text-[#20242B] inline-flex items-center gap-1.5 shadow-2xs cursor-pointer transition-all active:scale-[0.98]"
          >
            {editMeta ? <X className="w-3.5 h-3.5 text-[#6B7280]" /> : <Pen className="w-3.5 h-3.5 text-[#6B7280]" />}
            <span>{editMeta ? 'Đóng' : 'Chỉnh sửa số liệu'}</span>
          </button>
        )}
      </div>

      {editMeta && !closed ? (
        <MetaForm
          key={date}
          date={date}
          meta={meta}
          totalPassengers={displayTotalPassengers}
          onDone={() => setEditMeta(false)}
        />
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:gap-3">
          {CARDS.map((c) => (
            <div
              key={c.key}
              className="bg-[#FAFAFA] border border-[#EAECEF] rounded-xl sm:rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between gap-1.5 sm:gap-2 min-w-0"
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
                <span className="text-[0.6875rem] sm:text-xs font-semibold text-[#64748B] leading-[1.35] flex-1 min-w-0">
                  {c.label}
                </span>
                <span className={`w-5 h-5 sm:w-6 sm:h-6 rounded-md flex items-center justify-center shrink-0 ${c.tone}`}>
                  <c.icon className="w-3 h-3 sm:w-3.5 sm:h-3.5" strokeWidth={2.2} />
                </span>
              </div>
              <div className="text-[clamp(1.25rem,0.9rem+1.8vw,1.875rem)] font-bold font-numeric tabular-nums text-[#20242B] leading-[1.2] flex items-baseline flex-wrap gap-x-1">
                <span>{fmt.format(meta[c.key])}</span>
                <span className="text-[0.6875rem] sm:text-sm font-normal italic text-[#64748B] leading-none">
                  khách
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const toCleanInt = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;

export function parseMetaInputDigits(raw: string): number {
  const digits = raw.replace(/\D/g, '');
  return digits ? Math.min(Number(digits), 99_999_999_999) : 0;
}

export function resolveMetaForSave(meta: DayMeta, draft: DayMeta, autoFreeGate: number): DayMeta {
  const mang2Revenue =
    typeof draft.mang2Revenue === 'number' && Number.isFinite(draft.mang2Revenue)
      ? Math.max(0, Math.round(draft.mang2Revenue))
      : undefined;

  const base: DayMeta = {
    cableCarVisitors: toCleanInt(draft.cableCarVisitors),
    paidGateVisitors: toCleanInt(draft.paidGateVisitors),
    freeGateVisitors: toCleanInt(autoFreeGate),
    nightComboVisitors: toCleanInt(draft.nightComboVisitors),
    counterRevenue: 0,
    ...(mang2Revenue !== undefined ? { mang2Revenue } : {}),
  };

  const splitEditedOrPresent = draft.mang1Revenue !== undefined || draft.mang3Revenue !== undefined;
  if (splitEditedOrPresent) {
    const mang1Revenue = toCleanInt(draft.mang1Revenue);
    const mang3Revenue = toCleanInt(draft.mang3Revenue);
    return {
      ...base,
      mang1Revenue,
      mang3Revenue,
      counterRevenue: mang1Revenue + (mang2Revenue ?? 0) + mang3Revenue,
    };
  }

  return {
    ...base,
    counterRevenue: hasSplitRevenue(draft) ? resolveTotalRevenue(draft) : toCleanInt(meta.counterRevenue),
  };
}

export function MetaForm({
  date,
  meta,
  totalPassengers,
  onDone,
}: {
  date: string;
  meta: DayMeta;
  totalPassengers: number;
  onDone: () => void;
}) {
  const actor = useActor();
  const [draft, setDraft] = useState<DayMeta>(meta);
  const [busy, setBusy] = useState(false);

  const useFormulaFromFeb12 = date >= FREE_GATE_FORMULA_START_DATE;
  const autoFreeGate = resolveFreeGate(
    totalPassengers,
    draft.paidGateVisitors,
    draft.freeGateVisitors,
    date
  );
  const showLegacyHint = !hasSplitRevenue(meta) && meta.counterRevenue > 0;

  async function save() {
    setBusy(true);
    try {
      const payload = resolveMetaForSave(meta, draft, autoFreeGate);
      await saveMeta(date, payload, actor);
      toast.success('Đã lưu thông số đối soát.');
      onDone();
    } catch (e) {
      toast.error(`Không lưu được: ${writeErrorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-no-capture className="bg-[#FAFAFA] border border-[#EAECEF] rounded-xl p-3 space-y-3">
      <p className="text-xs font-bold text-slate-700">Cập nhật số liệu đối soát &amp; doanh thu:</p>
      {showLegacyHint && (
        <p className="text-[11px] text-slate-500">
          Tổng doanh thu cũ: <span className="font-semibold text-slate-700">{fmt.format(meta.counterRevenue)} đ</span> (giữ nguyên nếu không nhập Máng 1 / Máng 3).
        </p>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        {EDITABLE_META_KEYS.map((k) => {
          if (k === 'freeGateVisitors' && useFormulaFromFeb12) {
            return (
              <label key={k} className="block">
                <span className="text-[11px] font-semibold text-slate-600 flex items-center justify-between">
                  <span>{EDITABLE_META_LABEL[k]}:</span>
                  <span className="text-[9.5px] font-bold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                    Tự động
                  </span>
                </span>
                <input
                  type="text"
                  readOnly
                  value={fmt.format(autoFreeGate)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5 font-bold tabular-nums text-slate-700 cursor-not-allowed outline-none select-none"
                  title="Khách miễn phí = Khách chơi máng - Khách tính phí (áp dụng từ 12/02/2026)"
                />
                <span className="text-[10px] text-slate-400 mt-1 block leading-tight">
                  = Khách chơi máng ({fmt.format(totalPassengers)}) − Khách tính phí ({fmt.format(draft.paidGateVisitors)})
                </span>
              </label>
            );
          }
          const val = draft[k];
          return (
            <label key={k} className="block">
              <span className="text-[11px] font-semibold text-slate-600">{EDITABLE_META_LABEL[k]}:</span>
              <input
                type="text"
                inputMode="numeric"
                value={val ? fmt.format(val) : ''}
                placeholder="0"
                onChange={(e) => {
                  const nextVal = parseMetaInputDigits(e.target.value);
                  setDraft((d) => ({ ...d, [k]: nextVal }));
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-bold tabular-nums outline-none focus:border-slate-900"
              />
            </label>
          );
        })}
      </div>
      <button
        type="button"
        onClick={save}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 text-white px-3.5 py-2 text-xs font-bold disabled:opacity-50 cursor-pointer"
      >
        {busy && <LoaderCircle className="w-3.5 h-3.5 animate-spin" />} Lưu thông số
      </button>
    </div>
  );
}
