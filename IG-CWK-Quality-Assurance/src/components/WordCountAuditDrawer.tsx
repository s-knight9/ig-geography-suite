import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  CheckCircle2,
  RotateCcw,
  Sparkles,
  FileSearch,
  ToggleLeft,
  ToggleRight,
  Loader2,
  Search,
} from 'lucide-react';
import {
  ALL_EXCLUSION_REASONS,
  ExclusionReason,
  StructuredPdfBlock,
  WordCountBlockDecision,
  WordCountCategoryBreakdown,
  getEffectiveBlockDecision,
} from '../utils/googleDocsWordCounter';
import { GeographyWordCountResult } from '../utils/wordCountParser';
import { clampWordLimit } from './WordLimitOvershootBanner';

export interface WordCountAuditDrawerProps {
  wordCountResult: GeographyWordCountResult;
  blocks?: StructuredPdfBlock[];
  wordLimit: number;
  onWordLimitChange?: (limit: number) => void;
  classificationSource?: 'llm_verified' | 'heuristic';
  isClassifying?: boolean;
  medianBodyFontSize?: number;
  onToggleBlockOverride?: (blockId: string) => void;
  onResetOverrides?: () => void;
  defaultOpen?: boolean;
  defaultShowBlocks?: boolean;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onJumpToPage?: (page: number, yPercent: number) => void;
}

const EXCLUSION_BADGE_LABELS: Record<ExclusionReason, string> = {
  HEADING: 'HEADING',
  COVER_PAGE: 'COVER PAGE',
  TABLE: 'TABLE',
  CAPTION: 'CAPTION',
  BIBLIOGRAPHY: 'BIBLIOGRAPHY',
  HEADER_FOOTER: 'HEADER / FOOTER',
  TOC: 'TOC',
  DIAGRAM_LABEL: 'DIAGRAM LABEL',
};

const EXCLUSION_BADGE_STYLES: Record<ExclusionReason, string> = {
  HEADING: 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-900/50 dark:text-rose-200 dark:border-rose-700',
  COVER_PAGE: 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-900/50 dark:text-rose-200 dark:border-rose-700',
  TABLE: 'bg-orange-100 text-orange-800 border-orange-300 dark:bg-orange-900/50 dark:text-orange-200 dark:border-orange-700',
  CAPTION: 'bg-purple-100 text-purple-800 border-purple-300 dark:bg-purple-900/50 dark:text-purple-200 dark:border-purple-700',
  BIBLIOGRAPHY: 'bg-slate-200 text-slate-800 border-slate-400 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-600',
  HEADER_FOOTER: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-900/50 dark:text-red-200 dark:border-red-700',
  TOC: 'bg-red-100 text-red-800 border-red-300 dark:bg-red-900/50 dark:text-red-200 dark:border-red-700',
  DIAGRAM_LABEL: 'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-300 dark:bg-fuchsia-900/50 dark:text-fuchsia-200 dark:border-fuchsia-700',
};

type FilterMode = 'all' | 'included' | 'excluded';

export function WordCountAuditDrawer({
  wordCountResult,
  blocks: blocksProp,
  wordLimit,
  onWordLimitChange,
  classificationSource = 'heuristic',
  isClassifying = false,
  medianBodyFontSize,
  onToggleBlockOverride,
  onResetOverrides,
  defaultOpen = false,
  defaultShowBlocks = false,
  isOpen: controlledOpen,
  onOpenChange,
  onJumpToPage,
}: WordCountAuditDrawerProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [showBlockInspector, setShowBlockInspector] = useState(defaultShowBlocks);
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [reasonFilter, setReasonFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const isDrawerOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setDrawerOpen = (next: boolean) => {
    if (onOpenChange) {
      onOpenChange(next);
    } else {
      setInternalOpen(next);
    }
  };

  const resolvedBlocks = useMemo<StructuredPdfBlock[]>(
    () => blocksProp ?? wordCountResult.structuredBlocks ?? [],
    [blocksProp, wordCountResult.structuredBlocks]
  );

  const categoryBreakdown: WordCountCategoryBreakdown = useMemo(() => {
    if (wordCountResult.categoryBreakdown) return wordCountResult.categoryBreakdown;
    return {
      includedBodyWords: wordCountResult.evaluated_payload,
      headings: wordCountResult.breakdown.excludedHeadingWords,
      tables: wordCountResult.breakdown.excludedTableWords,
      captions: wordCountResult.breakdown.excludedFigureTitleWords,
      bibliography: wordCountResult.breakdown.excludedReferenceWords,
      headersFootersArtifacts:
        wordCountResult.breakdown.excludedMetaWords +
        wordCountResult.breakdown.excludedShortAnnotationWords,
    };
  }, [wordCountResult]);

  const totalExcludedWords =
    categoryBreakdown.headings +
    categoryBreakdown.tables +
    categoryBreakdown.captions +
    categoryBreakdown.bibliography +
    categoryBreakdown.headersFootersArtifacts;

  const { warningZone, overshoot, warningWordLimit } = wordCountResult;
  const includedWords = wordCountResult.evaluated_payload;
  const isOvershoot = includedWords > wordLimit;
  const isWarning = !isOvershoot && includedWords > warningWordLimit;

  const overrideCount = useMemo(
    () => resolvedBlocks.filter((b) => b.manualOverride === 'INCLUDE' || b.manualOverride === 'EXCLUDE').length,
    [resolvedBlocks]
  );

  const { includedCount, excludedCount, cumulativeAfterById } = useMemo(() => {
    let inc = 0;
    let exc = 0;
    let running = 0;
    const cumMap = new Map<string, number>();

    for (const b of resolvedBlocks) {
      if (getEffectiveBlockDecision(b) === 'INCLUDE') {
        inc++;
        running += b.wordCount;
      } else {
        exc++;
      }
      cumMap.set(b.id, running);
    }

    return { includedCount: inc, excludedCount: exc, cumulativeAfterById: cumMap };
  }, [resolvedBlocks]);

  const filteredBlocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return resolvedBlocks.filter((b) => {
      const effective = getEffectiveBlockDecision(b);
      if (filterMode === 'included' && effective !== 'INCLUDE') return false;
      if (filterMode === 'excluded' && effective !== 'EXCLUDE') return false;
      if (reasonFilter !== 'ALL') {
        if (effective !== 'EXCLUDE') return false;
        if ((b.exclusionReason ?? 'DIAGRAM_LABEL') !== reasonFilter) return false;
      }
      if (q && !b.text.toLowerCase().includes(q) && !String(b.page).includes(q)) return false;
      return true;
    });
  }, [resolvedBlocks, filterMode, reasonFilter, searchQuery]);

  const statTiles = [
    {
      label: 'Included Body',
      value: categoryBreakdown.includedBodyWords,
      colorClass: 'text-emerald-700 dark:text-emerald-400',
      bgClass: 'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70',
      prefix: '+',
    },
    {
      label: 'Headings',
      value: categoryBreakdown.headings,
      colorClass: 'text-rose-700 dark:text-rose-300',
      bgClass: 'bg-rose-50/60 dark:bg-rose-950/25 border-rose-200/80 dark:border-rose-900/60',
      prefix: '−',
    },
    {
      label: 'Tables',
      value: categoryBreakdown.tables,
      colorClass: 'text-orange-700 dark:text-orange-300',
      bgClass: 'bg-orange-50/60 dark:bg-orange-950/25 border-orange-200/80 dark:border-orange-900/60',
      prefix: '−',
    },
    {
      label: 'Captions',
      value: categoryBreakdown.captions,
      colorClass: 'text-purple-700 dark:text-purple-300',
      bgClass: 'bg-purple-50/60 dark:bg-purple-950/25 border-purple-200/80 dark:border-purple-900/60',
      prefix: '−',
    },
    {
      label: 'Bibliography',
      value: categoryBreakdown.bibliography,
      colorClass: 'text-slate-700 dark:text-slate-300',
      bgClass: 'bg-slate-100/80 dark:bg-slate-900/50 border-slate-300/80 dark:border-slate-700',
      prefix: '−',
    },
    {
      label: 'Headers / Footers / Artifacts',
      value: categoryBreakdown.headersFootersArtifacts,
      colorClass: 'text-red-700 dark:text-red-300',
      bgClass: 'bg-red-50/60 dark:bg-red-950/25 border-red-200/80 dark:border-red-900/60',
      prefix: '−',
    },
  ];

  let renderedAmberDivider = false;
  let renderedRedDivider = false;

  return (
    <div
      data-testid="word-count-audit-drawer"
      className="print:hidden rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/95 shadow-xs overflow-hidden"
    >
      {/* Collapsible Summary Header */}
      <button
        type="button"
        onClick={() => setDrawerOpen(!isDrawerOpen)}
        aria-expanded={isDrawerOpen}
        className={`w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
          isOvershoot
            ? 'bg-red-50/90 dark:bg-red-950/40 hover:bg-red-100/70 dark:hover:bg-red-950/60'
            : isWarning
              ? 'bg-amber-50/90 dark:bg-amber-950/35 hover:bg-amber-100/70 dark:hover:bg-amber-950/50'
              : 'bg-slate-50/90 dark:bg-slate-900/50 hover:bg-slate-100/80 dark:hover:bg-slate-900/70'
        }`}
      >
        <div className="flex items-center gap-2.5 flex-wrap min-w-0">
          {isOvershoot ? (
            <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
          ) : isWarning ? (
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          )}

          <span className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-100">
            Word Count Audit Inspector
          </span>

          <span
            data-testid="audit-included-word-count"
            className={`px-2 py-0.5 rounded-full text-[11px] font-black border ${
              isOvershoot
                ? 'bg-red-600 text-white border-red-700'
                : isWarning
                  ? 'bg-amber-200 text-amber-950 border-amber-400 dark:bg-amber-800 dark:text-amber-50 dark:border-amber-600'
                  : 'bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-900/60 dark:text-emerald-200 dark:border-emerald-700'
            }`}
          >
            {includedWords.toLocaleString()} / {wordLimit.toLocaleString()} body words
          </span>

          {isOvershoot && (
            <span className="px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-900/70 border border-red-300 dark:border-red-700 text-red-800 dark:text-red-200 text-[10px] font-black uppercase tracking-wider">
              Stop Marking (+{(includedWords - wordLimit).toLocaleString()} over)
            </span>
          )}

          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
            {totalExcludedWords.toLocaleString()} excluded
          </span>

          {overrideCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 border border-blue-300 dark:border-blue-700 text-[10px] font-bold">
              {overrideCount} manual {overrideCount === 1 ? 'override' : 'overrides'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isClassifying ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-700">
              <Loader2 className="w-3 h-3 animate-spin" /> Verifying Layout…
            </span>
          ) : classificationSource === 'llm_verified' ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700">
              <Sparkles className="w-3 h-3" /> AI Layout-Verified
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-600">
              Layout Heuristics
            </span>
          )}

          {medianBodyFontSize !== undefined && (
            <span className="hidden sm:inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
              {medianBodyFontSize}pt body
            </span>
          )}

          {isDrawerOpen ? (
            <ChevronUp className="w-4 h-4 text-slate-500" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500" />
          )}
        </div>
      </button>

      {/* Drawer Body */}
      {isDrawerOpen && (
        <div className="p-4 space-y-4 border-t border-slate-200 dark:border-slate-700">
          {/* Top Controls & Google Docs Parity Note */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <p className="text-slate-500 dark:text-slate-400 font-medium">
              Deterministic Google Docs-parity counter on verbatim <span className="font-bold text-emerald-700 dark:text-emerald-400">INCLUDED</span> body blocks only.
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              {onWordLimitChange && (
                <label className="inline-flex items-center gap-1.5 font-bold text-slate-600 dark:text-slate-300">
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
                    className="w-20 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-black text-slate-800 dark:text-slate-100 outline-none focus:border-blue-500"
                  />
                </label>
              )}

              {overrideCount > 0 && onResetOverrides && (
                <button
                  type="button"
                  onClick={onResetOverrides}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-[11px] font-bold transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset Overrides ({overrideCount})</span>
                </button>
              )}
            </div>
          </div>

          {/* Excluded Word Count Breakdown by Category */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {statTiles.map((tile) => (
              <div
                key={tile.label}
                className={`rounded-xl border p-2.5 flex flex-col justify-between ${tile.bgClass}`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 leading-tight">
                  {tile.label}
                </span>
                <span className={`text-lg font-black tabular-nums mt-1 ${tile.colorClass}`}>
                  {tile.prefix}
                  {tile.value.toLocaleString()}
                </span>
              </div>
            ))}
          </div>

          {/* Block Inspector Toggle Bar */}
          {resolvedBlocks.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  data-testid="toggle-block-inspector"
                  onClick={() => setShowBlockInspector((v) => !v)}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-black text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                >
                  <FileSearch className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>
                    {showBlockInspector ? 'Hide Extracted Blocks' : 'Inspect Extracted Blocks'} ({resolvedBlocks.length})
                  </span>
                </button>

                {showBlockInspector && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 p-0.5 text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => setFilterMode('all')}
                        className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                          filterMode === 'all'
                            ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                            : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                        }`}
                      >
                        All ({resolvedBlocks.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFilterMode('included')}
                        className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                          filterMode === 'included'
                            ? 'bg-emerald-600 text-white shadow-2xs'
                            : 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                        }`}
                      >
                        Included ({includedCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setFilterMode('excluded')}
                        className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                          filterMode === 'excluded'
                            ? 'bg-rose-600 text-white shadow-2xs'
                            : 'text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50'
                        }`}
                      >
                        Excluded ({excludedCount})
                      </button>
                    </div>

                    <select
                      aria-label="Filter excluded category"
                      value={reasonFilter}
                      onChange={(e) => setReasonFilter(e.target.value)}
                      className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-bold text-slate-700 dark:text-slate-200 outline-none"
                    >
                      <option value="ALL">All Categories</option>
                      {ALL_EXCLUSION_REASONS.map((reason) => (
                        <option key={reason} value={reason}>
                          {EXCLUSION_BADGE_LABELS[reason]}
                        </option>
                      ))}
                    </select>

                    <div className="relative">
                      <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search text or page…"
                        aria-label="Search extracted blocks"
                        className="pl-6 pr-2 py-1 w-40 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] text-slate-700 dark:text-slate-200 outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Color-Coded Block List */}
              {showBlockInspector && (
                <div className="max-h-[460px] overflow-y-auto pr-1 space-y-2">
                  {filteredBlocks.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-400 font-medium border border-dashed border-slate-300 dark:border-slate-700 rounded-xl">
                      No extracted blocks match the current filter.
                    </div>
                  ) : (
                    filteredBlocks.map((block) => {
                      const effective: WordCountBlockDecision = getEffectiveBlockDecision(block);
                      const isIncluded = effective === 'INCLUDE';
                      const isManual =
                        block.manualOverride === 'INCLUDE' || block.manualOverride === 'EXCLUDE';
                      const cumAfter = cumulativeAfterById.get(block.id) ?? 0;
                      const cumBefore = isIncluded ? Math.max(0, cumAfter - block.wordCount) : cumAfter;
                      const reason: ExclusionReason = block.exclusionReason ?? 'DIAGRAM_LABEL';

                      const showAmberDivider =
                        isIncluded &&
                        filterMode !== 'excluded' &&
                        reasonFilter === 'ALL' &&
                        !searchQuery.trim() &&
                        warningZone.isInWarningZone &&
                        !renderedAmberDivider &&
                        cumAfter > warningWordLimit;
                      if (showAmberDivider) renderedAmberDivider = true;

                      const showRedDivider =
                        isIncluded &&
                        filterMode !== 'excluded' &&
                        reasonFilter === 'ALL' &&
                        !searchQuery.trim() &&
                        overshoot.isOvershoot &&
                        !renderedRedDivider &&
                        cumAfter > wordLimit;
                      if (showRedDivider) renderedRedDivider = true;

                      const isPastLimit = isIncluded && cumBefore >= wordLimit;
                      const isInAmberRange =
                        isIncluded && !isPastLimit && cumAfter > warningWordLimit;

                      return (
                        <React.Fragment key={block.id}>
                          {showAmberDivider && (
                            <div
                              data-testid="audit-warning-divider"
                              className="px-3 py-1.5 rounded-lg bg-amber-100 dark:bg-amber-900/70 text-amber-950 dark:text-amber-50 border border-amber-400 dark:border-amber-600 text-[11px] font-black uppercase tracking-wide flex items-center justify-between gap-2"
                            >
                              <span>
                                ⚠️ Tolerance Zone Begins ({warningWordLimit.toLocaleString()}–{wordLimit.toLocaleString()}w)
                              </span>
                              <span>{warningWordLimit.toLocaleString()}w passed</span>
                            </div>
                          )}
                          {showRedDivider && (
                            <div
                              data-testid="audit-overshoot-divider"
                              className="px-3 py-2 rounded-lg bg-red-600 text-white border border-red-800 text-[11px] font-black uppercase tracking-wide flex items-center justify-between gap-2 shadow-xs"
                            >
                              <span>⚠️ Word Limit Overshoot: Stop Marking Here.</span>
                              <span>{wordLimit.toLocaleString()}w hard stop</span>
                            </div>
                          )}

                          <div
                            data-testid={`audit-block-${block.id}`}
                            data-decision={effective}
                            className={`rounded-xl border p-3 transition-colors text-xs ${
                              isIncluded
                                ? isPastLimit
                                  ? 'bg-red-50/70 dark:bg-red-950/35 border-red-300 dark:border-red-800 text-red-950 dark:text-red-100'
                                  : isInAmberRange
                                    ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100'
                                    : 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-800/80 text-slate-800 dark:text-slate-100'
                                : 'bg-rose-50/75 dark:bg-rose-950/25 border-rose-200 dark:border-rose-900/70 text-rose-900/80 dark:text-rose-200/80'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-black uppercase tracking-wider border ${
                                    isIncluded
                                      ? 'bg-emerald-600 text-white border-emerald-700'
                                      : EXCLUSION_BADGE_STYLES[reason]
                                  }`}
                                >
                                  {isIncluded ? 'INCLUDED' : EXCLUSION_BADGE_LABELS[reason]}
                                </span>

                                {isManual && (
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-blue-100 text-blue-800 border border-blue-300 dark:bg-blue-900/60 dark:text-blue-200 dark:border-blue-700">
                                    Manual
                                  </span>
                                )}

                                <button
                                  type="button"
                                  disabled={!onJumpToPage}
                                  onClick={() => onJumpToPage?.(block.page, block.yPercent)}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold bg-white/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 ${
                                    onJumpToPage ? 'hover:border-blue-400 hover:text-blue-600 cursor-pointer' : ''
                                  }`}
                                >
                                  p.{block.page}
                                </button>

                                <span className="text-[10px] font-semibold text-slate-400">
                                  {block.fontSize}pt
                                  {block.isBold ? ' • Bold' : ''}
                                  {block.isItalic ? ' • Italic' : ''}
                                </span>
                              </div>

                              <div className="flex items-center gap-2">
                                <span
                                  className={`text-[10px] font-black tabular-nums ${
                                    isIncluded
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-rose-600 dark:text-rose-400'
                                  }`}
                                >
                                  {isIncluded
                                    ? `+${block.wordCount}w (${cumAfter.toLocaleString()} total)`
                                    : `${block.wordCount}w excluded`}
                                </span>

                                {onToggleBlockOverride && (
                                  <button
                                    type="button"
                                    data-testid={`override-block-${block.id}`}
                                    onClick={() => onToggleBlockOverride(block.id)}
                                    title={
                                      isIncluded
                                        ? 'Exclude this block from word count'
                                        : 'Include this block in word count'
                                    }
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider border transition-colors cursor-pointer ${
                                      isIncluded
                                        ? 'bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/50'
                                        : 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                                    }`}
                                  >
                                    {isIncluded ? (
                                      <>
                                        <ToggleRight className="w-3 h-3 text-emerald-600" />
                                        <span>Exclude</span>
                                      </>
                                    ) : (
                                      <>
                                        <ToggleLeft className="w-3 h-3 text-rose-500" />
                                        <span>Include</span>
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                            </div>

                            <p
                              className={`whitespace-pre-wrap break-words leading-snug ${
                                isIncluded
                                  ? 'font-medium'
                                  : 'line-through decoration-rose-500/80 decoration-1 text-rose-800/75 dark:text-rose-200/70'
                              }`}
                            >
                              {block.text}
                            </p>
                          </div>
                        </React.Fragment>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
