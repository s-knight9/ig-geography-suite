import React from 'react';
import { ChevronLeft, ChevronRight, Loader2, CheckCircle2 } from 'lucide-react';

export interface ReportNavigationProps {
  currentIndex: number;
  totalReports: number;
  prevLabel?: string;
  nextLabel?: string;
  onPrevReport: () => void;
  onNextReport: () => void;
  isNavigating?: boolean;
  autoSaveStatus?: 'idle' | 'saving' | 'saved';
}

export function HeaderReportNav({
  currentIndex,
  totalReports,
  prevLabel,
  nextLabel,
  onPrevReport,
  onNextReport,
  isNavigating = false,
  autoSaveStatus = 'idle',
}: ReportNavigationProps) {
  if (totalReports <= 1 || currentIndex < 0) return null;

  const isFirst = currentIndex <= 0;
  const isLast = currentIndex >= totalReports - 1;

  return (
    <div
      data-testid="header-report-nav"
      className="print:hidden flex items-center gap-1.5 bg-slate-100 dark:bg-slate-900/90 px-2 py-1 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xs"
    >
      <button
        type="button"
        onClick={onPrevReport}
        disabled={isFirst || isNavigating}
        title={
          isFirst
            ? 'First report in list'
            : `Previous Report${prevLabel ? `: ${prevLabel}` : ''} (Alt+Left)`
        }
        aria-label="Previous Report"
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700 hover:shadow-2xs transition-all disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
      >
        <ChevronLeft className="w-4 h-4" />
        <span className="hidden xl:inline">Prev</span>
      </button>

      <span className="px-2 text-[11px] font-black text-slate-600 dark:text-slate-300 tracking-wide whitespace-nowrap">
        Report {currentIndex + 1} / {totalReports}
      </span>

      <button
        type="button"
        onClick={onNextReport}
        disabled={isLast || isNavigating}
        title={
          isLast
            ? 'Last report in list'
            : `Next Report${nextLabel ? `: ${nextLabel}` : ''} (Alt+Right)`
        }
        aria-label="Next Report"
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700 hover:shadow-2xs transition-all disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
      >
        <span className="hidden xl:inline">Next</span>
        <ChevronRight className="w-4 h-4" />
      </button>

      {autoSaveStatus === 'saving' && (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-600 dark:text-blue-400 pl-1 pr-1.5">
          <Loader2 className="w-3 h-3 animate-spin" />
          <span className="hidden sm:inline">Saving draft...</span>
        </span>
      )}
      {autoSaveStatus === 'saved' && (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 pl-1 pr-1.5">
          <CheckCircle2 className="w-3 h-3" />
          <span className="hidden sm:inline">Draft saved</span>
        </span>
      )}
    </div>
  );
}

export function FloatingSideReportArrows({
  currentIndex,
  totalReports,
  prevLabel,
  nextLabel,
  onPrevReport,
  onNextReport,
  isNavigating = false,
}: ReportNavigationProps) {
  if (totalReports <= 1 || currentIndex < 0) return null;

  const isFirst = currentIndex <= 0;
  const isLast = currentIndex >= totalReports - 1;

  return (
    <>
      <button
        type="button"
        data-testid="prev-report-arrow"
        onClick={onPrevReport}
        disabled={isFirst || isNavigating}
        title={
          isFirst
            ? 'First report in list'
            : `Previous Report${prevLabel ? `: ${prevLabel}` : ''} (Alt+Left)`
        }
        aria-label={`Previous Report${prevLabel ? `: ${prevLabel}` : ''}`}
        className="print:hidden fixed left-2 top-1/2 -translate-y-1/2 z-40 group flex items-center gap-1.5 w-10 h-14 hover:w-auto hover:pr-3 rounded-full bg-white/95 dark:bg-slate-800/95 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 shadow-lg hover:shadow-xl hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 backdrop-blur-sm transition-all justify-center disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
      >
        <ChevronLeft className="w-5 h-5 shrink-0" />
        {prevLabel && (
          <span className="hidden group-hover:inline-block text-[11px] font-bold max-w-[140px] truncate">
            {prevLabel}
          </span>
        )}
      </button>

      <button
        type="button"
        data-testid="next-report-arrow"
        onClick={onNextReport}
        disabled={isLast || isNavigating}
        title={
          isLast
            ? 'Last report in list'
            : `Next Report${nextLabel ? `: ${nextLabel}` : ''} (Alt+Right)`
        }
        aria-label={`Next Report${nextLabel ? `: ${nextLabel}` : ''}`}
        className="print:hidden fixed right-2 top-1/2 -translate-y-1/2 z-40 group flex items-center gap-1.5 w-10 h-14 hover:w-auto hover:pl-3 rounded-full bg-white/95 dark:bg-slate-800/95 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 shadow-lg hover:shadow-xl hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 backdrop-blur-sm transition-all justify-center disabled:opacity-25 disabled:pointer-events-none cursor-pointer"
      >
        {nextLabel && (
          <span className="hidden group-hover:inline-block text-[11px] font-bold max-w-[140px] truncate">
            {nextLabel}
          </span>
        )}
        <ChevronRight className="w-5 h-5 shrink-0" />
      </button>
    </>
  );
}
