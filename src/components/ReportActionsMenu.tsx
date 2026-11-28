import { useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, Send, Share2 } from 'lucide-react';

/** Sự kiện cầu nối giữa nút menu trên thanh Header và màn Báo Cáo Ca. */
export const REPORT_SHARE_EVENT = 'mt:report-share';
export const REPORT_EXPORT_EVENT = 'mt:report-export';

/**
 * Icon menu bên trái khung ngày tháng (chỉ hiện ở tab Báo Cáo Ca):
 * gom 2 hành động "Gửi báo cáo" và "Xuất Báo cáo" để thẻ báo cáo gọn gàng khi chụp gửi.
 */
export function ReportActionsMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | TouchEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('touchstart', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('touchstart', close);
    };
  }, [open]);

  const fire = (name: string) => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent(name));
  };

  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Gửi báo cáo / Xuất Báo cáo"
        title="Gửi báo cáo / Xuất Báo cáo"
        className={`w-[34px] h-[34px] rounded-xl border flex items-center justify-center active:scale-95 transition shadow-xs cursor-pointer ${
          open ? 'bg-red-50 border-red-200 text-[#D71920]' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
        }`}
      >
        <Share2 className="w-4 h-4" strokeWidth={2.2} />
      </button>
      {open && (
        <div className="absolute left-0 mt-2 w-48 rounded-2xl bg-white border border-slate-200 shadow-xl p-1.5 z-50">
          <button
            type="button"
            onClick={() => fire(REPORT_SHARE_EVENT)}
            className="w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-xl text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <span className="w-7 h-7 rounded-lg bg-[#D71920] text-white flex items-center justify-center">
              <Send className="w-3.5 h-3.5" />
            </span>
            Gửi báo cáo
          </button>
          <button
            type="button"
            onClick={() => fire(REPORT_EXPORT_EVENT)}
            className="w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-xl text-sm font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <span className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center">
              <FileSpreadsheet className="w-3.5 h-3.5" />
            </span>
            Xuất Báo cáo
          </button>
        </div>
      )}
    </div>
  );
}
