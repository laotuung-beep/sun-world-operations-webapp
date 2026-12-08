import { LoaderCircle, Lock, LockOpen, TrendingUp } from 'lucide-react';

export interface ReportHeaderCardProps {
  date: string;
  closed: boolean;
  /** Cho phép bấm biểu tượng để chốt / mở lại ngày (theo phân quyền canReopenDay). */
  canToggleClose: boolean;
  busyClose: boolean;
  onToggleClose: () => void;
}

/**
 * ReportHeaderCard (tinh gọn để ảnh gửi báo cáo sạch sẽ):
 * - Biểu tượng báo cáo đỏ đồng thời là nút Chốt ngày / Mở lại ngày (huy hiệu khóa ở góc, không xuất hiện trong ảnh chụp).
 * - Tiêu đề "BÁO CÁO VẬN HÀNH" + "Ngày DD/MM/YYYY".
 * - Hành động Gửi báo cáo / Xuất Báo cáo nằm ở menu trên thanh Header.
 */
export function ReportHeaderCard({ date, closed, canToggleClose, busyClose, onToggleClose }: ReportHeaderCardProps) {
  const [y, mo, d] = date.split('-');
  const hint = closed ? 'Đã chốt ngày — bấm để mở lại' : 'Bấm để chốt ngày';

  return (
    <div className="bg-white rounded-2xl border border-[#E5E7EB] p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3 shadow-xs">
      <button
        type="button"
        onClick={onToggleClose}
        disabled={busyClose || !canToggleClose}
        title={canToggleClose ? hint : closed ? 'Đã chốt ngày' : hint}
        aria-label={hint}
        className="relative w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-[#D71920] text-white flex items-center justify-center shrink-0 shadow-xs active:scale-95 transition disabled:cursor-default cursor-pointer"
      >
        <TrendingUp className="w-5 h-5 sm:w-6 sm:h-6 stroke-[2.5]" />
        <span
          data-no-capture
          className={`absolute -bottom-1.5 -right-1.5 w-5 h-5 rounded-full border-2 border-white flex items-center justify-center ${
            closed ? 'bg-slate-900 text-white' : 'bg-emerald-500 text-white'
          }`}
        >
          {busyClose ? (
            <LoaderCircle className="w-2.5 h-2.5 animate-spin" />
          ) : closed ? (
            <Lock className="w-2.5 h-2.5" strokeWidth={3} />
          ) : (
            <LockOpen className="w-2.5 h-2.5" strokeWidth={3} />
          )}
        </span>
      </button>
      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
        <h1 className="text-[0.875rem] sm:text-base font-extrabold uppercase tracking-tight text-[#20242B] leading-[1.3]">
          BÁO CÁO VẬN HÀNH
        </h1>
        <p className="text-[0.75rem] sm:text-sm font-medium text-[#64748B] leading-[1.35]">
          Ngày {d}/{mo}/{y}
        </p>
      </div>
    </div>
  );
}
