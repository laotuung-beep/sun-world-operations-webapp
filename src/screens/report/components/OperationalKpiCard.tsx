import { GrowthBadge, type GrowthData } from './GrowthBadge';

const fmt = new Intl.NumberFormat('vi-VN');

export interface OperationalKpiCardProps {
  passengers: number;
  passengersGrowth: GrowthData;
  activeMangCount: number;
  conversionRate: number;
  conversionGrowth: GrowthData;
  cableCarVisitors: number;
}

/**
 * OperationalKpiCard:
 * Symmetrical 2-column executive KPI card:
 * - Col 1: KHÁCH CHƠI MÁNG (Growth badge, big count, "● X Máng vận hành")
 * - Col 2: TỶ LỆ CHƠI / CÁP (Growth badge, big percentage, visual red progress bar, "X chơi / Y cáp")
 */
export function OperationalKpiCard({
  passengers,
  passengersGrowth,
  activeMangCount,
  conversionRate,
  conversionGrowth,
  cableCarVisitors,
}: OperationalKpiCardProps) {
  const safeFillRate = Math.min(100, Math.max(0, conversionRate));

  return (
    <div className="bg-white border border-[#E5E7EB] rounded-2xl p-3 sm:p-5 shadow-xs">
      <div className="grid grid-cols-2 divide-x divide-[#E5E7EB]">
        {/* Cột 1: KHÁCH CHƠI MÁNG */}
        <div className="pr-2 sm:pr-5 min-w-0 flex flex-col justify-between gap-2">
          <div>
            <div className="flex items-center justify-between gap-1 flex-wrap mb-1 sm:mb-2">
              <span className="text-[0.59375rem] sm:text-xs font-bold text-[#64748B] uppercase tracking-normal sm:tracking-wider leading-[1.3]">
                KHÁCH CHƠI MÁNG
              </span>
              <GrowthBadge growth={passengersGrowth} variant="kpi" />
            </div>
            <div className="text-[clamp(1.375rem,0.95rem+2.2vw,2.25rem)] font-bold font-numeric text-[#20242B] tabular-nums leading-[1.2] flex items-baseline flex-wrap gap-x-1">
              <span>{fmt.format(passengers)}</span>
              <span className="text-[0.6875rem] sm:text-base font-normal italic text-[#64748B] leading-none">
                khách
              </span>
            </div>
          </div>
          <div className="text-[0.6875rem] sm:text-xs font-medium text-[#6B7280] flex items-center gap-1.5 leading-[1.35]">
            <span className="w-2 h-2 rounded-full bg-[#16A34A] shrink-0" />
            <span className="min-w-0">{activeMangCount} Máng vận hành</span>
          </div>
        </div>

        {/* Cột 2: TỶ LỆ CHƠI / CÁP */}
        <div className="pl-2 sm:pl-5 min-w-0 flex flex-col justify-between gap-2">
          <div>
            <div className="flex items-center justify-between gap-1 flex-wrap mb-1 sm:mb-2">
              <span className="text-[0.59375rem] sm:text-xs font-bold text-[#64748B] uppercase tracking-normal sm:tracking-wider leading-[1.3]">
                TỶ LỆ CHƠI / CÁP
              </span>
              <GrowthBadge growth={conversionGrowth} variant="kpi" />
            </div>
            <div className="text-[clamp(1.375rem,0.95rem+2.2vw,2.25rem)] font-bold font-numeric text-[#20242B] tabular-nums leading-[1.2]">
              {conversionRate.toFixed(1)}%
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="w-full bg-[#F1F3F5] h-2 sm:h-2.5 rounded-full overflow-hidden border border-[#E5E7EB]">
              <div
                className="h-full bg-[#D71920] rounded-full transition-all duration-500 ease-out"
                style={{ width: `${safeFillRate}%` }}
              />
            </div>
            <div className="text-[0.6875rem] sm:text-xs font-medium tabular-nums text-[#6B7280] leading-[1.35]">
              <strong className="text-[#20242B] font-bold">{fmt.format(passengers)}</strong> chơi /{' '}
              <strong className="text-[#20242B] font-bold">{fmt.format(cableCarVisitors)}</strong> cáp
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

