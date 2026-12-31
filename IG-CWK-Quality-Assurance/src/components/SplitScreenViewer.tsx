import React, { useState, useRef } from 'react';
import { 
  ChevronLeft, 
  Columns, 
  FileText, 
  Upload, 
  Sun, 
  Moon, 
  Database, 
  ExternalLink, 
  Trophy, 
  Edit2, 
  Loader2, 
  FileQuestion, 
  CheckCircle2, 
  X,
  Sparkles,
  BookOpen,
  Info,
  AlertTriangle
} from 'lucide-react';
import { StudentSubmission, uploadSubmissionPdf, addOrUpdateSubmission, getSubmissionDocId } from '../db';
import { EvaluationResult } from '../types';
import { parseCandidateName } from '../nameParser';
import { EditableFeedbackList } from './EditableFeedbackList';
import { CriterionRubricDrawer, CriterionRubricTable } from './CriterionRubricDrawer';
import InteractiveCourseworkPdfViewer, {
  MarginBadgeItem,
  PdfJumpRequest,
} from './InteractiveCourseworkPdfViewer';
import { HeaderReportNav, FloatingSideReportArrows } from './ReportNavigationControls';
import {
  WordLimitOvershootBanner,
  readWordLimitPreference,
  writeWordLimitPreference,
  readWordCountWarningZonePreference,
  writeWordCountWarningZonePreference,
} from './WordLimitOvershootBanner';
import { WordCountAuditDrawer } from './WordCountAuditDrawer';
import type { PdfWordCountAnalysis } from '../utils/pdfWordCountAnalyzer';
import { downloadFeedbackPDF } from '../pdfReport';
import { CwkFeedbackItem, getDraftGradeAndBand, normalizeEvaluationResult } from '../utils/ragStyles';
import { DEFAULT_INCOMPLETE_EBI_NOTICE } from '../utils/cwkGradingRules';
import {
  applyBlockClassificationsAndOverrides,
  buildWordCountResultFromBlocks,
  getEffectiveBlockDecision,
  resolveWarningWordLimit,
  type WordCountBlockDecision,
} from '../utils/wordCountParser';
import type { ResolvedPdfLocation } from '../utils/pdfCoordinateResolver';
import {
  readIncludeMarginTagsPreference,
  writeIncludeMarginTagsPreference,
} from '../utils/annotatedPdfExporter';

interface SplitScreenViewerProps {
  student?: StudentSubmission;
  candidate?: StudentSubmission;
  initialStage?: 'Draft' | 'Final' | 'Compare';
  reportList?: StudentSubmission[];
  currentReportIndex?: number;
  onNextReport?: () => void;
  onPrevReport?: () => void;
  onClose: () => void;
  onUpdateStudent?: (updated: StudentSubmission) => void;
  onUploadFinal?: (student: StudentSubmission) => void;
  isDarkMode: boolean;
  toggleDarkMode?: () => void;
}

export default function SplitScreenViewer({
  student: initialStudentProp,
  candidate: initialCandidateProp,
  initialStage = 'Draft',
  reportList,
  currentReportIndex,
  onNextReport,
  onPrevReport,
  onClose,
  onUpdateStudent,
  onUploadFinal,
  isDarkMode,
  toggleDarkMode
}: SplitScreenViewerProps) {
  const initialStudent = (initialCandidateProp || initialStudentProp)!;
  const [student, setStudent] = useState<StudentSubmission>(initialStudent);
  const studentRef = useRef<StudentSubmission>(initialStudent);
  studentRef.current = student;

  const [wordLimit, setWordLimit] = useState<number>(readWordLimitPreference);
  const [pdfWordAnalysis, setPdfWordAnalysis] = useState<PdfWordCountAnalysis | null>(null);
  const [isClassifyingBlocks, setIsClassifyingBlocks] = useState(false);
  const [showWordAuditDrawer, setShowWordAuditDrawer] = useState(false);
  const [manualBlockOverrides, setManualBlockOverrides] = useState<Record<string, WordCountBlockDecision>>(
    () =>
      (initialStage === 'Final'
        ? initialStudent.finalEvaluation?.word_counts?.manual_block_overrides
        : initialStudent.draftEvaluation?.word_counts?.manual_block_overrides) ?? {}
  );
  const [isNavigatingReport, setIsNavigatingReport] = useState(false);
  const [navAutoSaveStatus, setNavAutoSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const navSavedTimerRef = useRef<number | null>(null);

  const handleWordLimitChange = React.useCallback((nextLimit: number) => {
    const saved = writeWordLimitPreference(nextLimit);
    setWordLimit(saved);
  }, []);

  React.useEffect(() => {
    if (initialCandidateProp || initialStudentProp) {
      const next = (initialCandidateProp || initialStudentProp)!;
      const cur = studentRef.current;
      const isSameStudent =
        next.candidateName === cur?.candidateName &&
        next.className === cur?.className &&
        next.assignmentName === cur?.assignmentName;
      if (hasPendingSummarySaveRef.current && isSameStudent) {
        return;
      }
      setStudent(next);
      studentRef.current = next;
      if (!isSameStudent) {
        setJumpRequest(null);
        setReplaceSuccess(false);
        setPdfWordAnalysis(null);
        setShowWordAuditDrawer(false);
        setManualBlockOverrides(
          (next.draftEvaluation?.word_counts?.manual_block_overrides ??
            next.finalEvaluation?.word_counts?.manual_block_overrides) ??
            {}
        );
        setActiveStage((prevStage) => {
          if (prevStage === 'Compare' && (next.comparativeEvaluation || (next.draftEvaluation && next.finalEvaluation))) {
            return 'Compare';
          }
          if (prevStage === 'Final' && next.finalEvaluation) return 'Final';
          if (prevStage === 'Draft' && next.draftEvaluation) return 'Draft';
          if (next.draftEvaluation) return 'Draft';
          if (next.finalEvaluation) return 'Final';
          return prevStage;
        });
      }
    }
  }, [initialCandidateProp, initialStudentProp]);

  const [activeStage, setActiveStage] = useState<'Draft' | 'Final' | 'Compare'>(() => {
    if (initialStage === 'Compare' && initialStudent.comparativeEvaluation) return 'Compare';
    if (initialStage === 'Final' && initialStudent.finalEvaluation) return 'Final';
    if (initialStudent.draftEvaluation) return 'Draft';
    if (initialStudent.finalEvaluation) return 'Final';
    return initialStage;
  });

  const [viewMode, setViewMode] = useState<'split' | 'report' | 'pdf'>('split');
  const [isUploading, setIsUploading] = useState(false);
  const [replaceSuccess, setReplaceSuccess] = useState(false);
  const [jumpRequest, setJumpRequest] = useState<PdfJumpRequest | null>(null);
  const [includeMarginTagsOnPrint, setIncludeMarginTagsOnPrint] = useState<boolean>(
    readIncludeMarginTagsPreference
  );
  const [showWordCountWarningZone, setShowWordCountWarningZone] = useState<boolean>(
    readWordCountWarningZonePreference
  );
  const [summarySaveState, setSummarySaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const summaryTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const compareSummaryTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const summarySaveTimerRef = useRef<number | null>(null);
  const summarySavedBadgeTimerRef = useRef<number | null>(null);
  const hasPendingSummarySaveRef = useRef(false);

  const handleToggleIncludeMarginTagsOnPrint = React.useCallback((checked: boolean) => {
    setIncludeMarginTagsOnPrint(checked);
    writeIncludeMarginTagsPreference(checked);
  }, []);

  const handleToggleWordCountWarningZone = React.useCallback((checked: boolean) => {
    setShowWordCountWarningZone(checked);
    writeWordCountWarningZonePreference(checked);
  }, []);
  const [expandedRubrics, setExpandedRubrics] = useState<Record<number, boolean>>({
    1: false,
    2: false,
    3: false,
    4: false,
    5: false,
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

  const allRubricsExpanded = [1, 2, 3, 4, 5].every((id) => !!expandedRubrics[id]);

  const toggleCriterionRubric = (criterionNumber: number) => {
    setExpandedRubrics((prev) => ({
      ...prev,
      [criterionNumber]: !prev[criterionNumber],
    }));
  };

  const toggleAllRubrics = () => {
    const nextState = !allRubricsExpanded;
    setExpandedRubrics({
      1: nextState,
      2: nextState,
      3: nextState,
      4: nextState,
      5: nextState,
    });
  };

  const { formattedName } = parseCandidateName(student.candidateName);

  const hasDraft = !!student.draftEvaluation;
  const hasFinal = !!student.finalEvaluation;
  const hasCompare = !!student.comparativeEvaluation || (hasDraft && hasFinal);

  const activePdfUrl = activeStage === 'Final' ? student.finalPdfUrl : student.draftPdfUrl;
  const activeStoragePath = activeStage === 'Final' ? student.finalStoragePath : student.draftStoragePath;
  const rawActiveEvaluation: EvaluationResult | undefined = activeStage === 'Final' ? student.finalEvaluation : student.draftEvaluation;
  const activeTeacherScores: Record<string, number> = (activeStage === 'Final' ? student.finalTeacherScores : student.draftTeacherScores) || {};

  const activeEvaluation = React.useMemo(
    () => (rawActiveEvaluation ? normalizeEvaluationResult(rawActiveEvaluation, activeTeacherScores) : undefined),
    [rawActiveEvaluation, activeTeacherScores]
  );

  const criteriaData = [
    { id: '1', name: 'Knowledge & Understanding (AO1)', scoreKey: 'ao1_knowledge' },
    { id: '2', name: 'Observation and collection of data (AO2)', scoreKey: 'ao2_observation' },
    { id: '3', name: 'Organisation and presentation of data (AO2)', scoreKey: 'ao2_organisation' },
    { id: '4', name: 'Analysis and interpretation (AO2)', scoreKey: 'ao2_analysis' },
    { id: '5', name: 'Conclusion and Evaluation (AO3)', scoreKey: 'ao3_conclusion' }
  ];

  const marginBadgeItems: MarginBadgeItem[] = React.useMemo(() => {
    if (!activeEvaluation?.scores) return [];
    const list: MarginBadgeItem[] = [];
    criteriaData.forEach((crit) => {
      const critObj = (activeEvaluation.scores as any)[crit.scoreKey];
      if (!critObj) return;
      const critNum = Number(crit.id);
      (['www', 'ebi'] as const).forEach((key) => {
        if (key === 'ebi' && critObj.isIncomplete === true) return;
        const items = critObj[key];
        if (!Array.isArray(items)) return;
        items.forEach((item: CwkFeedbackItem) => {
          list.push({
            ...item,
            criterionNumber: critNum,
            criterionTitle: crit.name,
          });
        });
      });
    });
    return list;
  }, [activeEvaluation]);

  const handleJumpToItem = (item: CwkFeedbackItem) => {
    if (viewMode === 'report') {
      setViewMode('split');
    }
    setJumpRequest({
      itemId: item.id,
      page: item.pdfLocation.page,
      yPercent: item.pdfLocation.yPercent,
      timestamp: Date.now(),
    });
  };

  const totalPossible = 60;

  // Calculate teacher total
  let teacherTotal = 0;
  if (activeEvaluation) {
    criteriaData.forEach(c => {
      teacherTotal += activeTeacherScores[c.scoreKey] ?? (activeEvaluation?.scores as any)?.[c.scoreKey]?.score ?? 0;
    });
  }

  const isDraftStage = activeStage === 'Draft';
  const draftGrade = getDraftGradeAndBand(teacherTotal);

  // Handle teacher score adjustments (+ / -)
  const handleScoreChange = async (scoreKey: string, newScore: number) => {
    if (newScore < 0) newScore = 0;
    if (newScore > 12) newScore = 12;

    const isFinalStage = activeStage === 'Final';
    const updatedScores = {
      ...(isFinalStage ? student.finalTeacherScores : student.draftTeacherScores),
      [scoreKey]: newScore
    };

    const updatedStudent: StudentSubmission = {
      ...student,
      ...(isFinalStage ? { finalTeacherScores: updatedScores } : { draftTeacherScores: updatedScores }),
      updatedAt: new Date().toISOString()
    };

    setStudent(updatedStudent);
    if (onUpdateStudent) onUpdateStudent(updatedStudent);
    await addOrUpdateSubmission(updatedStudent);
  };

  const persistActiveEvaluation = React.useCallback(
    async (mutator: (evalCopy: EvaluationResult) => boolean) => {
      const curStudent = studentRef.current;
      const isFinalStage = activeStage === 'Final';
      const rawEval = isFinalStage ? curStudent.finalEvaluation : curStudent.draftEvaluation;
      if (!rawEval) return;

      const teacherScores = isFinalStage ? curStudent.finalTeacherScores : curStudent.draftTeacherScores;
      const evalCopy = normalizeEvaluationResult(rawEval, teacherScores);
      if (!evalCopy?.scores) return;

      const changed = mutator(evalCopy);
      if (!changed) return;

      const updatedStudent: StudentSubmission = {
        ...curStudent,
        ...(isFinalStage ? { finalEvaluation: evalCopy } : { draftEvaluation: evalCopy }),
        updatedAt: new Date().toISOString(),
      };

      studentRef.current = updatedStudent;
      setStudent(updatedStudent);
      if (onUpdateStudent) onUpdateStudent(updatedStudent);
      await addOrUpdateSubmission(updatedStudent);
    },
    [activeStage, onUpdateStudent]
  );

  // Handle WWW/EBI feedback editing
  const handleFeedbackChange = async (ao: string, type: 'www' | 'ebi', newArray: CwkFeedbackItem[]) => {
    await persistActiveEvaluation((evalCopy) => {
      if (evalCopy.scores && (evalCopy.scores as any)[ao]) {
        (evalCopy.scores as any)[ao][type] = newArray;
        return true;
      }
      return false;
    });
  };

  const autoResizeSummaryTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(88, el.scrollHeight)}px`;
  };

  const flushPendingExecutiveSummarySave = React.useCallback(async () => {
    if (summarySaveTimerRef.current !== null) {
      window.clearTimeout(summarySaveTimerRef.current);
      summarySaveTimerRef.current = null;
    }
    if (!hasPendingSummarySaveRef.current) return;
    hasPendingSummarySaveRef.current = false;

    const toSave = studentRef.current;
    setSummarySaveState('saving');
    try {
      if (onUpdateStudent) onUpdateStudent(toSave);
      await addOrUpdateSubmission(toSave);
      setSummarySaveState('saved');
      if (summarySavedBadgeTimerRef.current !== null) {
        window.clearTimeout(summarySavedBadgeTimerRef.current);
      }
      summarySavedBadgeTimerRef.current = window.setTimeout(() => {
        setSummarySaveState('idle');
      }, 2000);
    } catch (err) {
      console.error('Failed to persist Moderator Executive Summary:', err);
      setSummarySaveState('idle');
    }
  }, [onUpdateStudent]);

  React.useEffect(() => {
    autoResizeSummaryTextarea(summaryTextareaRef.current);
    autoResizeSummaryTextarea(compareSummaryTextareaRef.current);
  }, [
    rawActiveEvaluation?.moderator_executive_summary,
    student.comparativeEvaluation?.moderator_executive_summary,
    activeStage,
    viewMode,
  ]);

  React.useEffect(() => {
    return () => {
      if (summarySavedBadgeTimerRef.current !== null) {
        window.clearTimeout(summarySavedBadgeTimerRef.current);
      }
      if (navSavedTimerRef.current !== null) {
        window.clearTimeout(navSavedTimerRef.current);
      }
      if (hasPendingSummarySaveRef.current) {
        void flushPendingExecutiveSummarySave();
      }
    };
  }, [flushPendingExecutiveSummarySave]);

  const resolvedReportList = reportList && reportList.length > 0 ? reportList : [];
  const resolvedReportIndex =
    typeof currentReportIndex === 'number' && currentReportIndex >= 0
      ? currentReportIndex
      : resolvedReportList.findIndex((s) => getSubmissionDocId(s) === getSubmissionDocId(student));
  const prevReportLabel =
    resolvedReportIndex > 0
      ? parseCandidateName(resolvedReportList[resolvedReportIndex - 1].candidateName).formattedName
      : undefined;
  const nextReportLabel =
    resolvedReportIndex >= 0 && resolvedReportIndex < resolvedReportList.length - 1
      ? parseCandidateName(resolvedReportList[resolvedReportIndex + 1].candidateName).formattedName
      : undefined;

  const autoSaveCurrentDraft = React.useCallback(async () => {
    if (summarySaveTimerRef.current !== null) {
      window.clearTimeout(summarySaveTimerRef.current);
      summarySaveTimerRef.current = null;
    }
    hasPendingSummarySaveRef.current = false;

    const cur = studentRef.current;
    const isFinalStage = activeStage === 'Final';
    const rawEval = isFinalStage ? cur.finalEvaluation : cur.draftEvaluation;
    const existingScores = isFinalStage ? cur.finalTeacherScores : cur.draftTeacherScores;

    let mergedTeacherScores = existingScores;
    if (rawEval?.scores && (!existingScores || Object.keys(existingScores).length === 0)) {
      mergedTeacherScores = {
        ao1_knowledge: rawEval.scores.ao1_knowledge?.score ?? 0,
        ao2_observation: rawEval.scores.ao2_observation?.score ?? 0,
        ao2_organisation: rawEval.scores.ao2_organisation?.score ?? 0,
        ao2_analysis: rawEval.scores.ao2_analysis?.score ?? 0,
        ao3_conclusion: rawEval.scores.ao3_conclusion?.score ?? 0,
      };
    }

    const snapshot: StudentSubmission = {
      ...cur,
      ...(mergedTeacherScores
        ? isFinalStage
          ? { finalTeacherScores: mergedTeacherScores }
          : { draftTeacherScores: mergedTeacherScores }
        : {}),
      updatedAt: new Date().toISOString(),
    };

    studentRef.current = snapshot;
    setStudent(snapshot);
    if (onUpdateStudent) onUpdateStudent(snapshot);
    try {
      await addOrUpdateSubmission(snapshot);
    } catch (err) {
      console.error('Auto-save draft error before report navigation:', err);
    }
  }, [activeStage, onUpdateStudent]);

  const handleNavigateReport = React.useCallback(
    async (direction: 'prev' | 'next') => {
      if (isNavigatingReport) return;
      if (direction === 'prev' && (!onPrevReport || resolvedReportIndex <= 0)) return;
      if (
        direction === 'next' &&
        (!onNextReport || resolvedReportIndex < 0 || resolvedReportIndex >= resolvedReportList.length - 1)
      ) {
        return;
      }

      setIsNavigatingReport(true);
      setNavAutoSaveStatus('saving');
      try {
        await autoSaveCurrentDraft();
        setNavAutoSaveStatus('saved');
        if (navSavedTimerRef.current !== null) {
          window.clearTimeout(navSavedTimerRef.current);
        }
        navSavedTimerRef.current = window.setTimeout(() => {
          setNavAutoSaveStatus('idle');
        }, 1500);

        if (direction === 'prev') {
          onPrevReport?.();
        } else {
          onNextReport?.();
        }
      } finally {
        setIsNavigatingReport(false);
      }
    },
    [
      isNavigatingReport,
      onPrevReport,
      onNextReport,
      resolvedReportIndex,
      resolvedReportList.length,
      autoSaveCurrentDraft,
    ]
  );

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || resolvedReportList.length <= 1) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void handleNavigateReport('prev');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        void handleNavigateReport('next');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resolvedReportList.length, handleNavigateReport]);

  const effectiveWordCount =
    pdfWordAnalysis?.wordCountResult.evaluated_payload ??
    activeEvaluation?.word_counts?.evaluated_payload ??
    0;
  const effectiveWarningLimit =
    pdfWordAnalysis?.wordCountResult.warningWordLimit ??
    resolveWarningWordLimit(wordLimit);
  const effectiveWarningPage =
    pdfWordAnalysis?.wordCountResult.warningZone.page ?? null;
  const effectiveOvershootPage =
    pdfWordAnalysis?.wordCountResult.overshoot.page ??
    activeEvaluation?.word_counts?.overshoot_page ??
    null;
  const isWordLimitWarningZone =
    activeStage !== 'Compare' &&
    effectiveWordCount > effectiveWarningLimit &&
    effectiveWordCount <= wordLimit;
  const isWordLimitOvershoot = activeStage !== 'Compare' && effectiveWordCount > wordLimit;
  const showWordAlertBanner = activeStage !== 'Compare' && effectiveWordCount > effectiveWarningLimit;

  // Sync manual block overrides when toggling between Draft and Final stages
  const lastSyncedStageKeyRef = useRef<string>(
    `${initialStudent.candidateName}::${initialStudent.className}::${initialStudent.assignmentName}::${activeStage}`
  );
  React.useEffect(() => {
    const stageKey = `${student.candidateName}::${student.className}::${student.assignmentName}::${activeStage}`;
    if (stageKey !== lastSyncedStageKeyRef.current) {
      lastSyncedStageKeyRef.current = stageKey;
      const stageEval = activeStage === 'Final' ? student.finalEvaluation : student.draftEvaluation;
      setManualBlockOverrides(stageEval?.word_counts?.manual_block_overrides ?? {});
    }
  }, [student.candidateName, student.className, student.assignmentName, student.draftEvaluation, student.finalEvaluation, activeStage]);

  const handleToggleBlockOverride = React.useCallback(
    (blockId: string) => {
      if (!pdfWordAnalysis) return;
      const target = pdfWordAnalysis.blocks.find((b) => b.id === blockId);
      if (!target) return;

      const currentEffective = getEffectiveBlockDecision(target);
      const nextDecision: WordCountBlockDecision =
        currentEffective === 'INCLUDE' ? 'EXCLUDE' : 'INCLUDE';

      setManualBlockOverrides((prev) => {
        const nextOverrides: Record<string, WordCountBlockDecision> = { ...prev };
        // If flipping back to automated classification, clear manual override cleanly
        if (nextDecision === target.decision) {
          delete nextOverrides[blockId];
        } else {
          nextOverrides[blockId] = nextDecision;
        }

        const updatedBlocks = applyBlockClassificationsAndOverrides(
          pdfWordAnalysis.blocks,
          undefined,
          nextOverrides
        ).map((b) =>
          b.id === blockId && nextOverrides[blockId] === undefined
            ? { ...b, manualOverride: undefined }
            : b
        );
        const recalculated = buildWordCountResultFromBlocks(updatedBlocks, { wordLimit });
        const compactClassifications: Record<string, { decision: WordCountBlockDecision; reason?: any }> = {};
        if (pdfWordAnalysis.classificationSource === 'llm_verified') {
          for (const b of pdfWordAnalysis.blocks) {
            compactClassifications[b.id] =
              b.decision === 'EXCLUDE'
                ? { decision: 'EXCLUDE', reason: b.exclusionReason }
                : { decision: 'INCLUDE' };
          }
        }

        void persistActiveEvaluation((evalCopy) => {
          evalCopy.word_counts = {
            ...evalCopy.word_counts,
            evaluated_payload: recalculated.evaluated_payload,
            excluded_ancillaries: recalculated.excluded_ancillaries,
            raw_file_extract: recalculated.raw_file_extract,
            word_limit: recalculated.wordLimit,
            warning_word_limit: recalculated.warningWordLimit,
            is_in_warning_zone: recalculated.warningZone.isInWarningZone,
            is_overshoot: recalculated.overshoot.isOvershoot,
            overshoot_by: recalculated.overshoot.overshootBy,
            overshoot_page: recalculated.overshoot.page ?? undefined,
            cutoff_anchor_quote: recalculated.overshoot.cutoffAnchorQuote || undefined,
            breakdown: recalculated.breakdown,
            category_breakdown: recalculated.categoryBreakdown,
            classification_source: pdfWordAnalysis.classificationSource,
            block_classifications:
              Object.keys(compactClassifications).length > 0
                ? compactClassifications
                : evalCopy.word_counts?.block_classifications,
            manual_block_overrides: nextOverrides,
            median_body_font_size: pdfWordAnalysis.medianBodyFontSize,
          };
          return true;
        });

        return nextOverrides;
      });
    },
    [pdfWordAnalysis, wordLimit, persistActiveEvaluation]
  );

  const handleResetBlockOverrides = React.useCallback(() => {
    setManualBlockOverrides({});
    if (!pdfWordAnalysis) return;
    const resetBlocks = pdfWordAnalysis.blocks.map((b) => ({
      ...b,
      manualOverride: undefined,
    }));
    const recalculated = buildWordCountResultFromBlocks(resetBlocks, { wordLimit });
    void persistActiveEvaluation((evalCopy) => {
      evalCopy.word_counts = {
        ...evalCopy.word_counts,
        evaluated_payload: recalculated.evaluated_payload,
        excluded_ancillaries: recalculated.excluded_ancillaries,
        raw_file_extract: recalculated.raw_file_extract,
        word_limit: recalculated.wordLimit,
        warning_word_limit: recalculated.warningWordLimit,
        is_in_warning_zone: recalculated.warningZone.isInWarningZone,
        is_overshoot: recalculated.overshoot.isOvershoot,
        overshoot_by: recalculated.overshoot.overshootBy,
        overshoot_page: recalculated.overshoot.page ?? undefined,
        cutoff_anchor_quote: recalculated.overshoot.cutoffAnchorQuote || undefined,
        breakdown: recalculated.breakdown,
        category_breakdown: recalculated.categoryBreakdown,
        manual_block_overrides: {},
      };
      return true;
    });
  }, [pdfWordAnalysis, wordLimit, persistActiveEvaluation]);

  const queueExecutiveSummaryPersist = (updatedStudent: StudentSubmission) => {
    studentRef.current = updatedStudent;
    setStudent(updatedStudent);
    hasPendingSummarySaveRef.current = true;
    setSummarySaveState('saving');

    if (summarySaveTimerRef.current !== null) {
      window.clearTimeout(summarySaveTimerRef.current);
    }
    summarySaveTimerRef.current = window.setTimeout(() => {
      void flushPendingExecutiveSummarySave();
    }, 600);
  };

  const handleExecutiveSummaryChange = (newValue: string) => {
    const curStudent = studentRef.current;
    const isFinalStage = activeStage === 'Final';
    const rawEval = isFinalStage ? curStudent.finalEvaluation : curStudent.draftEvaluation;
    if (!rawEval) return;

    const updatedEval: EvaluationResult = {
      ...rawEval,
      moderator_executive_summary: newValue,
    };

    const updatedStudent: StudentSubmission = {
      ...curStudent,
      ...(isFinalStage ? { finalEvaluation: updatedEval } : { draftEvaluation: updatedEval }),
      updatedAt: new Date().toISOString(),
    };

    queueExecutiveSummaryPersist(updatedStudent);
  };

  const handleComparativeSummaryChange = (newValue: string) => {
    const curStudent = studentRef.current;
    if (!curStudent.comparativeEvaluation) return;

    const updatedStudent: StudentSubmission = {
      ...curStudent,
      comparativeEvaluation: {
        ...curStudent.comparativeEvaluation,
        moderator_executive_summary: newValue,
      },
      updatedAt: new Date().toISOString(),
    };

    queueExecutiveSummaryPersist(updatedStudent);
  };

  // Handle persisting PDF margin badge drag-and-drop coordinates
  const handleUpdateItemLocation = React.useCallback(
    async (itemId: string, newLocation: CwkFeedbackItem['pdfLocation']) => {
      await persistActiveEvaluation((evalCopy) => {
        for (const crit of criteriaData) {
          const critScores = (evalCopy.scores as any)[crit.scoreKey];
          if (!critScores) continue;
          for (const listKey of ['www', 'ebi'] as const) {
            const arr = critScores[listKey];
            if (!Array.isArray(arr)) continue;
            const idx = arr.findIndex((it: CwkFeedbackItem) => it?.id === itemId);
            if (idx !== -1) {
              arr[idx] = { ...arr[idx], pdfLocation: newLocation };
              return true;
            }
          }
        }
        return false;
      });
    },
    [persistActiveEvaluation]
  );

  // Handle close-reading PDF coordinate resolution updates for unresolved/AI-estimated badges
  const handleResolvedLocations = React.useCallback(
    async (resolvedMap: Record<string, ResolvedPdfLocation>) => {
      await persistActiveEvaluation((evalCopy) => {
        let updatedAny = false;
        for (const crit of criteriaData) {
          const critScores = (evalCopy.scores as any)[crit.scoreKey];
          if (!critScores) continue;
          for (const listKey of ['www', 'ebi'] as const) {
            const arr = critScores[listKey];
            if (!Array.isArray(arr)) continue;
            for (let i = 0; i < arr.length; i++) {
              const item = arr[i] as CwkFeedbackItem;
              if (!item || item.pdfLocation?.isTeacherAdjusted) continue;
              const resolved = resolvedMap[item.id];
              if (resolved) {
                arr[i] = { ...item, pdfLocation: resolved };
                updatedAny = true;
              }
            }
          }
        }
        return updatedAny;
      });
    },
    [persistActiveEvaluation]
  );

  // Handle attaching / uploading the PDF in Firebase Storage
  const handleAttachFile = async (file: File) => {
    if (!file) return;

    const candidate = student;
    const stageToUpdate: 'Draft' | 'Final' = activeStage === 'Final' ? 'Final' : 'Draft';
    setIsUploading(true);
    setReplaceSuccess(false);

    try {
      const { pdfUrl, storagePath } = await uploadSubmissionPdf(file, candidate, stageToUpdate);
      const updatedStudent: StudentSubmission = {
        ...candidate,
        ...(stageToUpdate === 'Draft' 
          ? { draftPdfUrl: pdfUrl, draftStoragePath: storagePath } 
          : { finalPdfUrl: pdfUrl, finalStoragePath: storagePath }),
        updatedAt: new Date().toISOString()
      };

      // Update in Firestore
      await addOrUpdateSubmission(updatedStudent);

      // Update local React state so <iframe> immediately renders the PDF
      setStudent(updatedStudent);
      if (onUpdateStudent) onUpdateStudent(updatedStudent);

      setReplaceSuccess(true);
      setTimeout(() => setReplaceSuccess(false), 3000);
    } catch (err: any) {
      console.error("Firebase Storage PDF upload error:", err);
      alert(err?.message || "Failed to upload PDF. Please check Firebase Storage permissions.");
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  return (
    <div className={`fixed inset-0 z-50 flex flex-col bg-[#f8f9fc] dark:bg-slate-900 font-sans transition-colors print:static print:inset-auto print:h-auto print:overflow-visible print:block print:bg-white ${isDarkMode ? 'dark' : ''}`}>
      {/* Fixed Side Report Navigation Arrows */}
      {resolvedReportList.length > 1 && onPrevReport && onNextReport && (
        <FloatingSideReportArrows
          currentIndex={resolvedReportIndex}
          totalReports={resolvedReportList.length}
          prevLabel={prevReportLabel}
          nextLabel={nextReportLabel}
          onPrevReport={() => void handleNavigateReport('prev')}
          onNextReport={() => void handleNavigateReport('next')}
          isNavigating={isNavigatingReport}
          autoSaveStatus={navAutoSaveStatus}
        />
      )}

      {/* Top Header */}
      <header className="print:hidden h-18 px-6 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 shrink-0 shadow-xs z-20">
        {/* Left: Back & Candidate Details */}
        <div className="flex items-center gap-4">
          <button 
            onClick={onClose}
            className="w-10 h-10 rounded-full border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            title="Return to Directory"
          >
            <ChevronLeft className="w-5 h-5 mr-0.5" />
          </button>
          
          <div className="flex flex-col">
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-black text-slate-900 dark:text-slate-100 tracking-tight leading-none">
                {formattedName}
              </h2>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60 uppercase tracking-wider">
                {student.className}
              </span>
              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                • {student.assignmentName}
              </span>
            </div>
            <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mt-1">
              Coursework Split-Screen QA Assessment
            </p>
          </div>
        </div>

        {/* Center: Stage Toggle (Draft / Final / Compare) */}
        <div className="flex items-center bg-slate-100 dark:bg-slate-900/90 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shadow-inner">
          <button
            onClick={() => setActiveStage('Draft')}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${
              activeStage === 'Draft'
                ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-sm'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <span>Draft CWK</span>
            {student.draftPdfUrl && (
              <span className="w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-emerald-200 dark:ring-emerald-900" title="PDF Stored in Firebase" />
            )}
            {!hasDraft && (
              <span className="text-[9px] px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-slate-400 font-normal">None</span>
            )}
          </button>

          <button
            onClick={() => setActiveStage('Final')}
            className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${
              activeStage === 'Final'
                ? 'bg-white dark:bg-slate-700 text-emerald-600 dark:text-emerald-400 shadow-sm'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <span>Final CWK</span>
            {student.finalPdfUrl && (
              <span className="w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-emerald-200 dark:ring-emerald-900" title="PDF Stored in Firebase" />
            )}
            {!hasFinal && (
              <span className="text-[9px] px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-slate-400 font-normal">None</span>
            )}
          </button>

          {hasCompare && (
            <button
              onClick={() => setActiveStage('Compare')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                activeStage === 'Compare'
                  ? 'bg-white dark:bg-slate-700 text-purple-600 dark:text-purple-400 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-purple-500" />
              <span>Compare</span>
            </button>
          )}
        </div>

        {/* Right: Report Nav, View Mode Toggle & Actions */}
        <div className="flex items-center gap-3">
          {resolvedReportList.length > 1 && onPrevReport && onNextReport && (
            <HeaderReportNav
              currentIndex={resolvedReportIndex}
              totalReports={resolvedReportList.length}
              prevLabel={prevReportLabel}
              nextLabel={nextReportLabel}
              onPrevReport={() => void handleNavigateReport('prev')}
              onNextReport={() => void handleNavigateReport('next')}
              isNavigating={isNavigatingReport}
              autoSaveStatus={navAutoSaveStatus}
            />
          )}

          {/* View Mode Segmented Control */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <button
              onClick={() => setViewMode('split')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                viewMode === 'split'
                  ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
              title="50/50 Split View"
            >
              <Columns className="w-3.5 h-3.5 text-blue-500" />
              <span className="hidden sm:inline">Split View</span>
            </button>

            <button
              onClick={() => setViewMode('pdf')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                viewMode === 'pdf'
                  ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
              title="PDF Only"
            >
              <FileText className="w-3.5 h-3.5 text-emerald-500" />
              <span className="hidden sm:inline">PDF Only</span>
            </button>

            <button
              onClick={() => setViewMode('report')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                viewMode === 'report'
                  ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
              title="Report Only"
            >
              <Trophy className="w-3.5 h-3.5 text-amber-500" />
              <span className="hidden sm:inline">Report Only</span>
            </button>
          </div>

          {/* Download Feedback Report Button */}
          {activeEvaluation && (
            <button
              onClick={() => downloadFeedbackPDF(student, activeStage === 'Final' ? 'final' : 'draft')}
              className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-lg font-bold text-xs transition-colors"
              title="Download Feedback PDF"
            >
              <Upload className="w-3.5 h-3.5 rotate-180" />
              <span className="hidden md:inline">Download Report</span>
            </button>
          )}

          {/* Dark Mode Toggle */}
          {toggleDarkMode && (
            <button
              onClick={toggleDarkMode}
              className="w-9 h-9 rounded-full border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              title="Toggle theme"
            >
              {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          )}

          {/* Close Button */}
          <button
            onClick={onClose}
            className="w-9 h-9 rounded-full border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            title="Close Viewer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Split-Screen Container */}
      <div className="flex-1 flex overflow-hidden print:block print:overflow-visible">
        {/* LEFT PANE: PDF Viewer (Visible in 'split' or 'pdf' mode) */}
        {(viewMode === 'split' || viewMode === 'pdf') && (
          <div 
            className={`flex flex-col border-r border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-900/50 p-4 transition-all duration-300 ${
              viewMode === 'split'
                ? 'w-1/2 print:hidden'
                : 'w-full print:border-0 print:p-0 print:bg-white'
            }`}
          >
            {/* Left Pane Sub-Header */}
            <div className="print:hidden flex items-center justify-between pb-3 px-1">
              <div className="flex items-center gap-3">
                {/* Firebase Storage Badge */}
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 shadow-xs">
                  <Database className="w-3.5 h-3.5 text-blue-500" />
                  <span>Firebase Storage</span>
                </div>

                <span className="text-xs font-bold text-slate-600 dark:text-slate-400">
                  {activeStage === 'Final' ? 'Final Coursework Submission' : 'Draft Coursework Submission'}
                </span>

                {replaceSuccess && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/30 px-2 py-0.5 rounded">
                    <CheckCircle2 className="w-3 h-3" /> PDF Updated!
                  </span>
                )}
              </div>

              {/* Action Controls: Replace PDF & External Link */}
              <div className="flex items-center gap-2">
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  accept="application/pdf" 
                  className="hidden" 
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleAttachFile(file);
                  }}
                />
                
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 hover:border-blue-400 dark:hover:border-blue-500 text-slate-700 dark:text-slate-200 font-bold text-xs shadow-xs hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-all disabled:opacity-50"
                  title="Attach or replace coursework PDF in Firebase Storage"
                >
                  {isUploading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                      <span>Uploading...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      <span>{activePdfUrl ? 'Replace PDF' : 'Attach PDF'}</span>
                    </>
                  )}
                </button>

                {activePdfUrl && (
                  <a
                    href={activePdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-50 transition-colors shadow-xs"
                    title="Open PDF in new browser tab"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}
              </div>
            </div>

            {/* Left Pane PDF Frame / Empty State */}
            <div className="flex-1 rounded-xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm relative">
              {activePdfUrl ? (
                <InteractiveCourseworkPdfViewer
                  pdfUrl={activePdfUrl}
                  title={`${formattedName} - ${activeStage} CWK`}
                  studentName={formattedName}
                  items={marginBadgeItems}
                  jumpRequest={jumpRequest}
                  includeMarginTagsOnPrint={includeMarginTagsOnPrint}
                  onToggleIncludeMarginTagsOnPrint={handleToggleIncludeMarginTagsOnPrint}
                  onUpdateItemLocation={handleUpdateItemLocation}
                  onResolvedLocations={handleResolvedLocations}
                  wordLimit={wordLimit}
                  onWordLimitChange={handleWordLimitChange}
                  onWordCountComputed={setPdfWordAnalysis}
                  savedBlockClassifications={activeEvaluation?.word_counts?.block_classifications}
                  manualBlockOverrides={manualBlockOverrides}
                  onClassificationStateChange={setIsClassifyingBlocks}
                  showWordCountWarningZone={showWordCountWarningZone}
                  onToggleWordCountWarningZone={handleToggleWordCountWarningZone}
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-slate-50 dark:bg-slate-800/40">
                  <div className="w-16 h-16 rounded-2xl bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-4">
                    <FileQuestion className="w-8 h-8" />
                  </div>
                  <h3 className="text-base font-bold text-slate-800 dark:text-slate-200 mb-1">
                    No PDF attached for {activeStage} CWK
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mb-6">
                    A raw coursework PDF has not yet been linked to Firebase Storage for this stage. You can attach one directly without re-running grading.
                  </p>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploading}
                    className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-xs shadow-md transition-all disabled:opacity-50"
                  >
                    {isUploading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-white" />
                        <span>Uploading...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="w-4 h-4" />
                        <span>Attach Coursework PDF</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* RIGHT PANE: Report & Evaluation (Visible in 'split' or 'report' mode) */}
        {(viewMode === 'split' || viewMode === 'report') && (
          <div 
            className={`igqa-printable-report flex flex-col bg-white dark:bg-slate-800 overflow-y-auto p-6 lg:p-8 transition-all duration-300 print:w-full print:max-w-none print:overflow-visible print:p-0 print:bg-white print:text-slate-900 ${
              viewMode === 'split' ? 'w-1/2' : 'w-full max-w-5xl mx-auto'
            }`}
          >
            {showWordAlertBanner && showWordCountWarningZone && (
              <div className="-mx-6 lg:-mx-8 -mt-6 lg:-mt-8 mb-5 sticky top-0 z-30">
                <WordLimitOvershootBanner
                  totalWords={effectiveWordCount}
                  wordLimit={wordLimit}
                  warningWordLimit={effectiveWarningLimit}
                  warningPage={effectiveWarningPage}
                  overshootPage={effectiveOvershootPage}
                  onWordLimitChange={handleWordLimitChange}
                  onJumpToWarning={
                    pdfWordAnalysis?.warningOverlay
                      ? () => {
                          if (viewMode === 'report') setViewMode('split');
                          setJumpRequest({
                            itemId: 'warning-amber-start',
                            page: pdfWordAnalysis.warningOverlay!.page,
                            yPercent: pdfWordAnalysis.warningOverlay!.yPercent,
                            timestamp: Date.now(),
                          });
                        }
                      : undefined
                  }
                  onJumpToCutoff={
                    pdfWordAnalysis?.overshootOverlay
                      ? () => {
                          if (viewMode === 'report') setViewMode('split');
                          setJumpRequest({
                            itemId: 'overshoot-cutoff',
                            page: pdfWordAnalysis.overshootOverlay!.page,
                            yPercent: pdfWordAnalysis.overshootOverlay!.yPercent,
                            timestamp: Date.now(),
                          });
                        }
                      : undefined
                  }
                  onToggleTextPreview={
                    pdfWordAnalysis
                      ? () => setShowWordAuditDrawer((v) => !v)
                      : undefined
                  }
                  isTextPreviewOpen={showWordAuditDrawer}
                  sticky={false}
                />
              </div>
            )}
            {activeStage === 'Compare' && student.comparativeEvaluation ? (
              /* Comparative Evaluation View */
              <div className="space-y-6 pb-20">
                <div className="bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/60 rounded-2xl p-6 shadow-sm">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h3 className="text-purple-700 dark:text-purple-300 font-bold uppercase tracking-widest text-xs flex items-center gap-2">
                      <Sparkles className="w-4 h-4" /> Comparative Moderation Analysis
                    </h3>
                    <span className="print:hidden inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-purple-500/80 dark:text-purple-300/80">
                      <Edit2 className="w-3 h-3" />
                      {summarySaveState === 'saving'
                        ? 'Saving...'
                        : summarySaveState === 'saved'
                          ? 'Saved'
                          : 'Editable'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-4 my-4">
                    <div className="bg-white dark:bg-slate-800 p-4 rounded-xl border border-purple-100 dark:border-purple-900/40">
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Draft Score</span>
                      <span className="text-3xl font-black text-slate-800 dark:text-slate-100">
                        {student.comparativeEvaluation.cwk1_total_score} <span className="text-sm text-slate-400">/ 60</span>
                      </span>
                    </div>
                    <div className="bg-white dark:bg-slate-800 p-4 rounded-xl border border-purple-100 dark:border-purple-900/40">
                      <span className="text-[10px] font-bold text-purple-600 uppercase tracking-wider block mb-1">Final Score</span>
                      <span className="text-3xl font-black text-purple-700 dark:text-purple-300">
                        {student.comparativeEvaluation.cwk2_total_score} <span className="text-sm text-purple-400">/ 60</span>
                      </span>
                    </div>
                  </div>
                  <textarea
                    ref={compareSummaryTextareaRef}
                    value={student.comparativeEvaluation.moderator_executive_summary ?? ''}
                    onChange={(e) => {
                      handleComparativeSummaryChange(e.target.value);
                      autoResizeSummaryTextarea(e.target);
                    }}
                    onBlur={() => {
                      void flushPendingExecutiveSummarySave();
                    }}
                    placeholder="Enter comparative moderator executive summary..."
                    aria-label="Comparative Moderator Executive Summary"
                    className="print:hidden w-full bg-white/80 dark:bg-slate-900/60 border border-purple-200 dark:border-purple-800/60 rounded-md px-3 py-2 text-slate-700 dark:text-slate-200 text-sm leading-relaxed font-medium focus:outline-none focus:ring-2 focus:ring-purple-500/40 focus:border-purple-500 resize-none transition-colors"
                    rows={4}
                  />
                  <p className="hidden print:block text-slate-700 text-sm leading-relaxed font-medium whitespace-pre-wrap">
                    {student.comparativeEvaluation.moderator_executive_summary || ''}
                  </p>
                </div>

                {student.comparativeEvaluation.academic_integrity_report && (
                  <div className="bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-2xl p-6 shadow-sm">
                    <h4 className="text-slate-700 dark:text-slate-300 font-bold uppercase tracking-widest text-xs mb-2">
                      Academic Integrity & Progress Audit
                    </h4>
                    <p className="text-slate-600 dark:text-slate-400 text-sm leading-relaxed">
                      {student.comparativeEvaluation.academic_integrity_report}
                    </p>
                  </div>
                )}
              </div>
            ) : activeEvaluation ? (
              /* Active Stage Evaluation Rubric */
              <div className="space-y-5 pb-20 print:pb-0 print:space-y-3">
                {/* Print-Only Page 1 Top Header Bar */}
                <div
                  data-testid="print-report-cover-header"
                  className="hidden print:flex items-start justify-between gap-6 pb-3 mb-3 border-b border-slate-200 break-inside-avoid"
                >
                  <div>
                    <h1 className="text-2xl font-black text-slate-900 tracking-tight leading-tight">
                      {formattedName}
                    </h1>
                    <span className="inline-block mt-1.5 px-2.5 py-0.5 rounded-md border border-blue-300 bg-blue-50 text-blue-600 text-[10px] font-bold uppercase tracking-wider">
                      {activeStage.toUpperCase()} CWK
                    </span>
                    <p className="text-xs font-medium text-slate-500 mt-1.5">
                      Class: {student.className} &nbsp;|&nbsp; Assessment: {student.assignmentName}
                    </p>
                  </div>

                  <div className="flex items-start gap-7 shrink-0 pt-0.5">
                    {isDraftStage ? (
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 block mb-1">
                          Grade &amp; Band
                        </span>
                        <span
                          data-testid="print-draft-grade-band"
                          className="text-3xl font-black text-blue-600 tracking-tight leading-none block"
                        >
                          {draftGrade.label}
                        </span>
                      </div>
                    ) : (
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 block mb-1">
                          Teacher Moderated
                        </span>
                        <div className="flex items-baseline gap-1">
                          <span className="text-3xl font-black text-blue-600 leading-none">
                            {teacherTotal}
                          </span>
                          <span className="text-xs font-bold text-slate-400">/{totalPossible}</span>
                        </div>
                      </div>
                    )}

                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                        Word Count
                      </span>
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-2xl font-black text-slate-900 leading-none">
                          {effectiveWordCount}
                        </span>
                        <span className="text-[10px] font-bold text-slate-400 uppercase">Words</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* On-Screen Score / Band Summary Cards (hidden on print report) */}
                <div className="print:hidden grid grid-cols-2 xl:grid-cols-4 gap-3 break-inside-avoid">
                  <div className="bg-blue-50/70 dark:bg-blue-900/20 rounded-xl p-4 border border-blue-200/80 dark:border-blue-900/40">
                    <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400 uppercase tracking-wider block mb-1">
                      Grade &amp; Band
                    </span>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl lg:text-3xl font-black text-blue-600 dark:text-blue-400 tracking-tight">
                        {draftGrade.label}
                      </span>
                    </div>
                  </div>

                  <div className="bg-slate-50 dark:bg-slate-700/40 rounded-xl p-4 border border-slate-200 dark:border-slate-700">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1">
                      IGQA Mark
                    </span>
                    <div className="flex items-baseline gap-1">
                      <span className="text-2xl lg:text-3xl font-black text-slate-800 dark:text-slate-100">
                        {activeEvaluation.total_score ??
                          criteriaData.reduce(
                            (sum, c) =>
                              sum + Number((activeEvaluation?.scores as any)?.[c.scoreKey]?.score ?? 0),
                            0
                          )}
                      </span>
                      <span className="text-xs font-bold text-slate-400">/{totalPossible}</span>
                    </div>
                  </div>

                  <div className="bg-blue-50/40 dark:bg-blue-900/15 rounded-xl p-4 border border-blue-100 dark:border-blue-900/40">
                    <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400 uppercase tracking-wider block mb-1">
                      Teacher Mark
                    </span>
                    <div className="flex items-baseline gap-1">
                      <span className="text-2xl lg:text-3xl font-black text-blue-700 dark:text-blue-300">
                        {teacherTotal}
                      </span>
                      <span className="text-xs font-bold text-blue-400/80">/{totalPossible}</span>
                    </div>
                  </div>

                  <div
                    className={`rounded-xl p-4 border transition-colors ${
                      isWordLimitOvershoot
                        ? 'bg-red-100/80 dark:bg-red-950/40 border-red-300 dark:border-red-800'
                        : isWordLimitWarningZone
                          ? 'bg-amber-100/80 dark:bg-amber-950/35 border-amber-300 dark:border-amber-700'
                          : 'bg-slate-50 dark:bg-slate-700/40 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${
                          isWordLimitOvershoot
                            ? 'text-red-600 dark:text-red-400'
                            : isWordLimitWarningZone
                              ? 'text-amber-700 dark:text-amber-300'
                              : 'text-slate-400'
                        }`}
                      >
                        {(isWordLimitOvershoot || isWordLimitWarningZone) && <AlertTriangle className="w-3 h-3" />}
                        Word Count
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowWordAuditDrawer((v) => !v)}
                        className="text-[10px] font-bold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        {showWordAuditDrawer ? 'Hide audit' : 'Audit count'}
                      </button>
                    </div>
                    <div className="flex items-baseline gap-1">
                      <span
                        className={`text-2xl font-black ${
                          isWordLimitOvershoot
                            ? 'text-red-600 dark:text-red-400'
                            : isWordLimitWarningZone
                              ? 'text-amber-700 dark:text-amber-300'
                              : 'text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {effectiveWordCount}
                      </span>
                      <span className="text-xs font-bold text-slate-400">
                        / {wordLimit}
                      </span>
                    </div>
                  </div>
                </div>

                {pdfWordAnalysis && (
                  <WordCountAuditDrawer
                    wordCountResult={pdfWordAnalysis.wordCountResult}
                    blocks={pdfWordAnalysis.blocks}
                    wordLimit={wordLimit}
                    onWordLimitChange={handleWordLimitChange}
                    classificationSource={pdfWordAnalysis.classificationSource}
                    isClassifying={isClassifyingBlocks}
                    medianBodyFontSize={pdfWordAnalysis.medianBodyFontSize}
                    onToggleBlockOverride={handleToggleBlockOverride}
                    onResetOverrides={handleResetBlockOverrides}
                    isOpen={showWordAuditDrawer}
                    onOpenChange={setShowWordAuditDrawer}
                    onJumpToPage={(page, yPercent) => {
                      if (viewMode === 'report') setViewMode('split');
                      setJumpRequest({
                        itemId: `audit-page-${page}`,
                        page,
                        yPercent,
                        timestamp: Date.now(),
                      });
                    }}
                  />
                )}

                {/* Moderator Executive Summary */}
                <div
                  data-testid="moderator-executive-summary"
                  className="igqa-exec-summary bg-[#F8FAFC] dark:bg-slate-800/80 rounded-lg p-5 border border-[#CBD5E1] dark:border-slate-700 border-l-4 border-l-[#2563EB] shadow-2xs break-inside-avoid"
                >
                  <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#E2E8F0] dark:border-slate-700">
                    <h3 className="text-[#1D4ED8] dark:text-blue-400 font-bold uppercase tracking-widest text-xs flex items-center gap-2">
                      <Trophy className="w-4 h-4 text-[#2563EB] dark:text-blue-400" /> Moderator Executive Summary ({activeStage.toUpperCase()} CWK)
                    </h3>
                    <span className="print:hidden inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                      <Edit2 className="w-3 h-3" />
                      {summarySaveState === 'saving'
                        ? 'Saving...'
                        : summarySaveState === 'saved'
                          ? 'Saved'
                          : 'Editable'}
                    </span>
                  </div>
                  <textarea
                    ref={summaryTextareaRef}
                    value={activeEvaluation.moderator_executive_summary ?? ''}
                    onChange={(e) => {
                      handleExecutiveSummaryChange(e.target.value);
                      autoResizeSummaryTextarea(e.target);
                    }}
                    onBlur={() => {
                      void flushPendingExecutiveSummarySave();
                    }}
                    placeholder="Enter moderator executive summary..."
                    aria-label="Moderator Executive Summary"
                    className="print:hidden w-full bg-white/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-md px-3 py-2 text-[#1E293B] dark:text-slate-200 leading-[1.55] text-[12.5px] font-medium focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 resize-none transition-colors"
                    rows={4}
                  />
                  <p className="hidden print:block text-[#1E293B] leading-[1.55] text-[12.5px] font-medium whitespace-pre-wrap">
                    {activeEvaluation.moderator_executive_summary || ''}
                  </p>
                </div>

                {/* Detailed Criterion Rubric */}
                <div className="space-y-4 print:space-y-0">
                  <div className="print:hidden flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200 dark:border-slate-700">
                    <h3 className="font-bold text-slate-800 dark:text-slate-200 uppercase tracking-widest text-xs flex items-center gap-2">
                      <FileText className="w-4 h-4 text-blue-500" /> Detailed Criterion Rubric
                    </h3>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-slate-400 font-medium">5 Criteria • 12 Marks Each</span>
                      <button
                        type="button"
                        onClick={toggleAllRubrics}
                        className="print:hidden inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-900/60 dark:hover:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                      >
                        <BookOpen className="w-3 h-3 text-blue-500" />
                        <span>{allRubricsExpanded ? 'Collapse All Rubrics' : 'Expand All Rubrics'}</span>
                      </button>
                    </div>
                  </div>

                  {criteriaData.map((crit) => {
                    const res = (activeEvaluation?.scores as any)?.[crit.scoreKey];
                    if (!res) return null;
                    const ts = activeTeacherScores[crit.scoreKey] ?? res.score;
                    const criterionNumber = Number(crit.id);

                    return (
                      <div 
                        key={crit.id}
                        data-criterion-page={crit.id}
                        className={`igqa-criterion-block ${criterionNumber > 1 ? 'igqa-criterion-page-break' : ''} border border-slate-200 dark:border-slate-700 rounded-xl p-4 bg-white dark:bg-slate-800/90 shadow-2xs print:border-0 print:p-0 print:bg-white print:shadow-none`}
                      >
                        {/* Print-Only Top-of-Section Expanded RAG Rubric Table */}
                        <div className="hidden print:block mb-2.5">
                          <CriterionRubricTable criterionNumber={criterionNumber} />
                        </div>

                        <div className="flex items-center justify-between mb-3 print:mb-2">
                          <h4 className="font-bold text-sm text-slate-800 dark:text-slate-100 flex items-center gap-2 print:text-slate-900">
                            <span className="w-6 h-6 rounded-lg bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 flex items-center justify-center text-xs font-black">
                              {crit.id}
                            </span>
                            {crit.name}
                          </h4>

                          {/* Teacher Moderated Score Pill / Stepper (hidden in Draft print/PDF; no IGQA QA pill anywhere) */}
                          <div className="flex items-center gap-3">
                            <div
                              className={`${isDraftStage ? 'print:hidden ' : ''}flex items-center gap-1.5 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800/60 px-2 py-0.5 rounded-lg`}
                            >
                              <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400 uppercase flex items-center gap-1">
                                Teacher:
                              </span>
                              <div className="flex items-center">
                                <button
                                  onClick={() => handleScoreChange(crit.scoreKey, ts - 1)}
                                  className="print:hidden w-5 h-5 rounded hover:bg-blue-200 dark:hover:bg-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-300 font-bold text-xs"
                                  title="Decrease mark"
                                >
                                  -
                                </button>
                                <span className="font-black text-blue-700 dark:text-blue-300 text-sm px-1.5 min-w-[20px] text-center">
                                  {ts}
                                </span>
                                <button
                                  onClick={() => handleScoreChange(crit.scoreKey, ts + 1)}
                                  className="print:hidden w-5 h-5 rounded hover:bg-blue-200 dark:hover:bg-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-300 font-bold text-xs"
                                  title="Increase mark"
                                >
                                  +
                                </button>
                              </div>
                              <span className="text-[10px] font-bold text-slate-400">/12</span>
                            </div>
                          </div>
                        </div>

                        <CriterionRubricDrawer
                          criterionNumber={criterionNumber}
                          isOpen={!!expandedRubrics[criterionNumber]}
                          onToggle={() => toggleCriterionRubric(criterionNumber)}
                          hideInPrint={true}
                        />

                        {/* WWW & EBI Feedback Points */}
                        <div className="mt-4 space-y-3 print:mt-2 print:space-y-2">
                          {res.www && (
                            <EditableFeedbackList
                              items={res.www}
                              criterionId={crit.id}
                              criterionScore={ts}
                              type="WWW"
                              isEditable={true}
                              onChange={(newVal) => handleFeedbackChange(crit.scoreKey, 'www', newVal)}
                              onJumpToItem={handleJumpToItem}
                            />
                          )}

                          {res.isIncomplete ? (
                            <div
                              data-testid={`incomplete-ebi-notice-${crit.id}`}
                              className="flex items-start gap-2.5 rounded-xl px-4 py-3 bg-slate-100/80 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700/80 text-slate-600 dark:text-slate-300"
                            >
                              <Info className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0 mt-0.5" />
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                                  {DEFAULT_INCOMPLETE_EBI_NOTICE}
                                </p>
                                {res.incompleteNote && res.incompleteNote !== DEFAULT_INCOMPLETE_EBI_NOTICE && (
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    {res.incompleteNote}
                                  </p>
                                )}
                              </div>
                            </div>
                          ) : (
                            res.ebi && (
                              <EditableFeedbackList
                                items={res.ebi}
                                criterionId={crit.id}
                                criterionScore={ts}
                                type="EBI"
                                isEditable={true}
                                onChange={(newVal) => handleFeedbackChange(crit.scoreKey, 'ebi', newVal)}
                                onJumpToItem={handleJumpToItem}
                              />
                            )
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              /* No Evaluation State */
              <div className="h-full flex flex-col items-center justify-center p-12 text-center">
                <div className="w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-700 text-slate-400 flex items-center justify-center mb-4">
                  <FileQuestion className="w-8 h-8" />
                </div>
                <h3 className="text-base font-bold text-slate-800 dark:text-slate-200 mb-1">
                  No {activeStage} Evaluation Available
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mb-6">
                  {activeStage === 'Final'
                    ? "This student does not have a Final coursework evaluation recorded yet."
                    : "No Draft report found for this candidate in this assignment."}
                </p>
                {activeStage === 'Final' && onUploadFinal && (
                  <button
                    onClick={() => onUploadFinal(student)}
                    className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-xs shadow-md transition-all"
                  >
                    <Upload className="w-4 h-4" /> Upload Final CWK Now
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
