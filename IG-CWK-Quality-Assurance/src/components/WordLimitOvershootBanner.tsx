import React from 'react';
import {
  DEFAULT_IGCSE_WORD_LIMIT,
  GeographyWordCountResult,
  ParsedWordBlock,
  resolveWarningWordLimit,
} from '../utils/wordCountParser';
import { AlertTriangle, Eye, EyeOff, ArrowDownCircle } from 'lucide-react';

const WORD_LIMIT_STORAGE_KEY = 'igqa_cwk_max_word_limit_v2';
const WARNING_ZONE_VISIBLE_STORAGE_KEY = 'igqa_cwk_show_word_count_warning_zone';

export function readWordCountWarningZonePreference(): boolean {
  try {
    const raw = window.localStorage.getItem(WARNING_ZONE_VISIBLE_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function writeWordCountWarningZonePreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(WARNING_ZONE_VISIBLE_STORAGE_KEY, String(enabled));
  } catch {
    // ignore storage quota errors
  }
}

export function clampWordLimit(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_IGCSE_WORD_LIMIT;
  return Math.min(10000, Math.max(100, Math.round(val)));
}

export function readWordLimitPreference(): number {
  try {
    const raw = window.localStorage.getItem(WORD_LIMIT_STORAGE_KEY);
    if (!raw) return DEFAULT_IGCSE_WORD_LIMIT;
    return clampWordLimit(Number(raw));
  } catch {
    return DEFAULT_IGCSE_WORD_LIMIT;
  }
}

export function writeWordLimitPreference(limit: number): number {
  const clamped = clampWordLimit(limit);
  try {
    window.localStorage.setItem(WORD_LIMIT_STORAGE_KEY, String(clamped));
  } catch {
    // ignore storage quota errors
  }
  return clamped;
}

export interface WordLimitOvershootBannerProps {
  totalWords: number;
  wordLimit: number;
  warningWordLimit?: number;
  warningPage?: number | null;
  overshootPage?: number | null;
  onWordLimitChange?: (limit: number) => void;
  onJumpToWarning?: () => void;
  onJumpToCutoff?: () => void;
  onToggleTextPreview?: () => void;
  isTextPreviewOpen?: boolean;
  sticky?: boolean;
  compact?: boolean;
}

export function WordLimitOvershootBanner({
  totalWords,
  wordLimit,
  warningWordLimit,
  warningPage,
  overshootPage,
  onWordLimitChange,
  onJumpToWarning,
  onJumpToCutoff,
  onToggleTextPreview,
  isTextPreviewOpen,
  sticky = true,
  compact = false,
}: WordLimitOvershootBannerProps) {
  const resolvedWarningLimit =
    typeof warningWordLimit === 'number' && Number.isFinite(warningWordLimit)
      ? warningWordLimit
      : resolveWarningWordLimit(wordLimit);

  if (totalWords <= resolvedWarningLimit) return null;

  const isHardOvershoot = totalWords > wordLimit;
  const overBy = Math.max(0, totalWords - wordLimit);
  const remainingBeforeHardStop = Math.max(0, wordLimit - totalWords);

  if (!isHardOvershoot) {
    return (
      <div
        role="status"
        data-testid="word-limit-warning-banner"
        className={`${sticky ? 'sticky top-0 z-30' : ''} print:hidden bg-amber-100 dark:bg-amber-900/80 text-amber-950 dark:text-amber-50 border-b-2 border-amber-400 dark:border-amber-600 shadow-md ${
          compact ? 'px-3 py-2' : 'px-4 py-2.5'
        } flex flex-wrap items-center justify-between gap-2`}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
          <span className="font-black text-xs sm:text-sm tracking-wide uppercase">
            ⚠️ WORD COUNT WARNING ZONE ({resolvedWarningLimit.toLocaleString()}–{wordLimit.toLocaleString()} WORDS)
          </span>
          <span className="px-2 py-0.5 rounded-full bg-amber-200/90 dark:bg-amber-800/80 border border-amber-400/70 text-[11px] font-bold whitespace-nowrap">
            {totalWords.toLocaleString()} / {wordLimit.toLocaleString()} max words ({remainingBeforeHardStop.toLocaleString()} remaining before hard stop)
          </span>
          {warningPage != null && warningPage > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-white/60 dark:bg-amber-950/50 text-[11px] font-bold whitespace-nowrap">
              Amber Zone Starts: Page {warningPage}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onWordLimitChange && (
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold bg-amber-200/70 dark:bg-amber-800/70 border border-amber-400/60 rounded-lg px-2 py-1">
              <span>Max:</span>
              <input
                type="number"
                min={100}
                max={10000}
                step={50}
                value={wordLimit}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (Number.isFinite(parsed) && parsed >= 100) {
                    onWordLimitChange(clampWordLimit(parsed));
                  }
                }}
                aria-label="Configurable max word limit"
                className="w-16 bg-white text-slate-900 font-black text-xs rounded px-1.5 py-0.5 outline-none"
              />
            </label>
          )}

          {onJumpToWarning && (
            <button
              type="button"
              onClick={onJumpToWarning}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 text-white hover:bg-amber-700 font-black text-[11px] uppercase tracking-wider shadow-xs transition-colors cursor-pointer"
            >
              <ArrowDownCircle className="w-3.5 h-3.5" />
              <span>Jump to {resolvedWarningLimit.toLocaleString()}w Mark</span>
            </button>
          )}

          {onToggleTextPreview && (
            <button
              type="button"
              onClick={onToggleTextPreview}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white text-amber-900 border border-amber-300 hover:bg-amber-50 font-black text-[11px] uppercase tracking-wider shadow-xs transition-colors cursor-pointer"
            >
              {isTextPreviewOpen ? (
                <>
                  <EyeOff className="w-3.5 h-3.5" />
                  <span>Hide Shading</span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" />
                  <span>Inspect Shading</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="word-limit-overshoot-banner"
      className={`${sticky ? 'sticky top-0 z-30' : ''} print:hidden bg-red-100 dark:bg-red-950/90 text-red-900 dark:text-red-100 border-b-2 border-red-400 dark:border-red-700 shadow-md ${
        compact ? 'px-3 py-2' : 'px-4 py-2.5'
      } flex flex-wrap items-center justify-between gap-2`}
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-red-600 text-white font-black text-xs sm:text-sm tracking-wide uppercase shadow-2xs">
          <AlertTriangle className="w-4 h-4 text-amber-200 shrink-0" />
          ⚠️ WORD LIMIT OVERSHOOT: STOP MARKING HERE.
        </span>
        <span className="px-2 py-0.5 rounded-full bg-red-200/80 dark:bg-red-900/80 border border-red-400/60 text-red-950 dark:text-red-100 text-[11px] font-bold whitespace-nowrap">
          {totalWords.toLocaleString()} / {wordLimit.toLocaleString()} max words (+{overBy.toLocaleString()} over)
        </span>
        {overshootPage != null && overshootPage > 0 && (
          <span className="px-2 py-0.5 rounded-full bg-white/70 dark:bg-red-900/50 text-red-900 dark:text-red-200 text-[11px] font-bold whitespace-nowrap">
            Cutoff: Page {overshootPage}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        {onWordLimitChange && (
          <label className="inline-flex items-center gap-1.5 text-[11px] font-bold bg-red-200/70 dark:bg-red-900/70 border border-red-400/60 rounded-lg px-2 py-1">
            <span>Max:</span>
            <input
              type="number"
              min={100}
              max={10000}
              step={50}
              value={wordLimit}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed) && parsed >= 100) {
                  onWordLimitChange(clampWordLimit(parsed));
                }
              }}
              aria-label="Configurable max word limit"
              className="w-16 bg-white text-slate-900 font-black text-xs rounded px-1.5 py-0.5 outline-none"
            />
          </label>
        )}

        {onJumpToWarning && (
          <button
            type="button"
            onClick={onJumpToWarning}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200 font-black text-[11px] uppercase tracking-wider shadow-xs transition-colors cursor-pointer"
          >
            <span>{resolvedWarningLimit.toLocaleString()}w Mark</span>
          </button>
        )}

        {onJumpToCutoff && (
          <button
            type="button"
            onClick={onJumpToCutoff}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 text-white hover:bg-red-700 font-black text-[11px] uppercase tracking-wider shadow-xs transition-colors cursor-pointer"
          >
            <ArrowDownCircle className="w-3.5 h-3.5" />
            <span>Jump to Cutoff</span>
          </button>
        )}

        {onToggleTextPreview && (
          <button
            type="button"
            onClick={onToggleTextPreview}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white text-red-700 border border-red-300 hover:bg-red-50 font-black text-[11px] uppercase tracking-wider shadow-xs transition-colors cursor-pointer"
          >
            {isTextPreviewOpen ? (
              <>
                <EyeOff className="w-3.5 h-3.5" />
                <span>Hide Stop Break</span>
              </>
            ) : (
              <>
                <Eye className="w-3.5 h-3.5" />
                <span>Inspect Stop Break</span>
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}

const CATEGORY_BADGE_LABELS: Record<ParsedWordBlock['category'], string> = {
  body: 'Body Prose (Included)',
  annotation_included: 'Annotation >= 10w (Included)',
  annotation_excluded: 'Short Annotation < 10w (Excluded)',
  heading: 'Heading (Excluded)',
  figure_title: 'Figure/Graph Title (Excluded)',
  table: 'Data Table (Excluded)',
  references: 'References/Bibliography (Excluded)',
  toc_or_meta: 'TOC / Page Meta (Excluded)',
  page_marker: 'Page Break',
};

export interface ParsedDocumentOvershootPreviewProps {
  wordCountResult: GeographyWordCountResult;
  onWordLimitChange?: (limit: number) => void;
}

export function ParsedDocumentOvershootPreview({
  wordCountResult,
  onWordLimitChange,
}: ParsedDocumentOvershootPreviewProps) {
  const { warningZone, overshoot, blocks, warningWordLimit, wordLimit } = wordCountResult;
  const [showExcludedBlocks, setShowExcludedBlocks] = React.useState(false);

  const visibleBlocks = blocks.filter((b) => {
    if (b.category === 'page_marker') return false;
    if (!b.included && !showExcludedBlocks) return false;
    return true;
  });

  let amberDividerRendered = false;
  let redDividerRendered = false;

  return (
    <div className="print:hidden rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/90 overflow-hidden shadow-xs">
      <div className="px-5 py-3 bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
            Strict Syllabus Document Audit
          </span>
          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-300">
            {wordCountResult.evaluated_payload.toLocaleString()} / {wordLimit.toLocaleString()} max words
          </span>
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
            Amber: {warningWordLimit.toLocaleString()}–{wordLimit.toLocaleString()}
          </span>
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-900 border border-red-300">
            Red: &gt; {wordLimit.toLocaleString()}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {onWordLimitChange && (
            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
              <span>Max Limit:</span>
              <input
                type="number"
                min={100}
                max={10000}
                step={50}
                value={wordLimit}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (Number.isFinite(parsed) && parsed >= 100) {
                    onWordLimitChange(clampWordLimit(parsed));
                  }
                }}
                className="w-20 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-black text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
              />
            </label>
          )}

          <button
            type="button"
            onClick={() => setShowExcludedBlocks((v) => !v)}
            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
          >
            {showExcludedBlocks ? 'Hide Excluded Blocks' : 'Show Excluded Blocks'}
          </button>
        </div>
      </div>

      <div className="max-h-[440px] overflow-y-auto p-5 space-y-3 text-sm leading-relaxed">
        {visibleBlocks.map((block) => {
          if (!block.included) {
            return (
              <div
                key={block.index}
                className="px-3 py-2 rounded-lg bg-slate-100/80 dark:bg-slate-900/50 border border-dashed border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs"
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {CATEGORY_BADGE_LABELS[block.category]}
                  </span>
                  <span className="text-[10px] font-bold text-slate-400">
                    {block.wordCount}w (excluded)
                  </span>
                </div>
                <p className="truncate">{block.cleanText}</p>
              </div>
            );
          }

          const segments =
            block.segments && block.segments.length > 0
              ? block.segments
              : [{ zone: 'normal' as const, text: block.cleanText }];

          return (
            <React.Fragment key={block.index}>
              {segments.map((seg, segIdx) => {
                const showAmberDivider =
                  seg.zone === 'amber' && warningZone.isInWarningZone && !amberDividerRendered;
                if (showAmberDivider) amberDividerRendered = true;

                const showRedDivider =
                  seg.zone === 'red' && overshoot.isOvershoot && !redDividerRendered;
                if (showRedDivider) redDividerRendered = true;

                return (
                  <React.Fragment key={`${block.index}-${segIdx}`}>
                    {showAmberDivider && (
                      <div
                        data-testid="warning-amber-divider"
                        className="my-2 px-4 py-2 rounded-xl bg-amber-100 dark:bg-amber-900/70 text-amber-950 dark:text-amber-50 border border-amber-400 dark:border-amber-600 shadow-xs flex items-center justify-between gap-3"
                      >
                        <span className="font-black text-xs uppercase tracking-wide">
                          ⚠️ TOLERANCE ZONE: {warningWordLimit.toLocaleString()}–{wordLimit.toLocaleString()} WORDS
                        </span>
                        <span className="text-[11px] font-bold bg-amber-200/90 dark:bg-amber-800 px-2 py-0.5 rounded-full shrink-0">
                          {warningWordLimit.toLocaleString()}-word threshold passed
                        </span>
                      </div>
                    )}

                    {showRedDivider && (
                      <div
                        data-testid="overshoot-stop-divider"
                        className="my-3 px-4 py-3 rounded-xl bg-red-600 text-white border-2 border-red-800 shadow-md flex items-center justify-between gap-3"
                      >
                        <span className="font-black text-xs sm:text-sm uppercase tracking-wide">
                          ⚠️ WORD LIMIT OVERSHOOT: STOP MARKING HERE.
                        </span>
                        <span className="text-[11px] font-bold bg-red-800/80 px-2.5 py-0.5 rounded-full shrink-0">
                          {wordLimit.toLocaleString()}-word absolute max reached
                        </span>
                      </div>
                    )}

                    {seg.zone === 'amber' ? (
                      <div
                        data-testid="warning-amber-text"
                        className="p-3 rounded-xl bg-amber-100/85 dark:bg-amber-900/35 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100"
                      >
                        {segIdx === 0 && (
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                              {CATEGORY_BADGE_LABELS[block.category]} • Amber Zone ({warningWordLimit.toLocaleString()}–{wordLimit.toLocaleString()}w)
                              {block.page ? ` • p.${block.page}` : ''}
                            </span>
                            <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                              {block.cumulativeIncludedWordsAfter.toLocaleString()} total
                            </span>
                          </div>
                        )}
                        <p>{seg.text}</p>
                      </div>
                    ) : seg.zone === 'red' ? (
                      <div
                        data-testid="disqualified-overshoot-text"
                        aria-disabled="true"
                        className="p-3 rounded-xl bg-red-100/90 dark:bg-red-950/50 border border-red-300 dark:border-red-800 text-red-900/75 dark:text-red-200/75 opacity-60 blur-[1.5px] select-none pointer-events-none"
                      >
                        {segIdx === 0 && (
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-red-700 dark:text-red-300">
                              {CATEGORY_BADGE_LABELS[block.category]} • Disqualified (&gt; {wordLimit.toLocaleString()}w)
                            </span>
                            <span className="text-[10px] font-bold text-red-500">{block.wordCount}w</span>
                          </div>
                        )}
                        <p>{seg.text}</p>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl bg-slate-50/70 dark:bg-slate-900/40 border border-slate-200/80 dark:border-slate-700/70 text-slate-800 dark:text-slate-200">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                            {CATEGORY_BADGE_LABELS[block.category]}
                            {block.page ? ` • p.${block.page}` : ''}
                          </span>
                          <span className="text-[10px] font-bold text-slate-400">
                            +{block.wordCount}w ({block.cumulativeIncludedWordsAfter.toLocaleString()} total)
                          </span>
                        </div>
                        <p>{seg.text}</p>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}
