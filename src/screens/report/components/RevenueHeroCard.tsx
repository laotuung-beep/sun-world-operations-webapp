import { GrowthBadge, type GrowthData } from './GrowthBadge';

const fmt = new Intl.NumberFormat('vi-VN');

export interface RevenueHeroCardProps {
  revenue: number;
  growth: GrowthData;
}

/**
 * RevenueHeroCard:
 * - Solid brand red background (#D71920), rounded-2xl
 * - High contrast white typography
 * - "DOANH THU" label + translucent tag "✓ Vé tại quầy"
 * - White pill growth badge (▲ +X.X%)
 * - Formatted currency with italic "VNĐ"
 */
export function RevenueHeroCard({ revenue, growth }: RevenueHeroCardProps) {
  return (
    <div className="bg-[#D71920] border-transparent text-white rounded-2xl p-3.5 sm:p-5 sm:px-6 shadow-sm flex flex-col gap-1.5 sm:gap-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
          <span className="text-[0.75rem] sm:text-sm font-bold text-white uppercase tracking-wide whitespace-nowrap shrink-0 leading-[1.35]">
            DOANH THU
          </span>
          <span className="bg-white/20 text-white border border-white/30 backdrop-blur-xs px-2 py-0.5 rounded-md text-[0.6875rem] sm:text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 leading-[1.35]">
            ✓ Vé tại quầy
          </span>
        </div>
        <GrowthBadge growth={growth} variant="hero" />
      </div>

      <div className="text-[clamp(1.625rem,1rem+3vw,2.75rem)] font-bold font-numeric text-white leading-[1.15] tabular-nums tracking-tight mt-0.5 sm:mt-1 flex items-baseline flex-wrap gap-x-1.5">
        <span>{fmt.format(revenue)}</span>
        <span className="text-[0.9375rem] sm:text-2xl font-normal italic text-white/90 leading-none">VNĐ</span>
      </div>
    </div>
  );
}
