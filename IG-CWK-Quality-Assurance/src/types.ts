import type { CwkFeedbackItem, RagBadgeColor } from './utils/ragStyles';
import type {
  BlockClassificationEntry,
  WordCountBlockDecision,
  WordCountCategoryBreakdown,
} from './utils/googleDocsWordCounter';
export type { CwkFeedbackItem, RagBadgeColor };

export interface CriterionResult {
  score: number;
  www: (CwkFeedbackItem | string)[];
  ebi: (CwkFeedbackItem | string)[];
  isIncomplete?: boolean;
  incompleteNote?: string;
}

export interface StageCompletenessEntry {
  status: 'complete' | 'incomplete';
  reason: string;
}

export interface SectionCompletenessMap {
  introduction_and_hypotheses: StageCompletenessEntry;
  methodology: StageCompletenessEntry;
  data_presentation: StageCompletenessEntry;
  data_analysis_and_interpretation: StageCompletenessEntry;
  conclusion_and_evaluation: StageCompletenessEntry;
}

export type JustificationStatus = 'missing' | 'partial' | 'present';
export type HypothesisJustificationStatus = JustificationStatus;
export type MethodJustificationStatus = JustificationStatus;

export interface HypothesisAudit {
  hasHypotheses: boolean;
  hasExpectedOutcomes: boolean;
  hasSubstantiveGeographicalJustification: boolean;
  justificationStatus?: HypothesisJustificationStatus;
  justificationSummary: string;
  hypothesesAnchorQuote?: string;
  hypothesesPage?: number;
  hypothesesYPercent?: number;
}

export interface MethodologyAudit {
  hasMethods: boolean;
  hasSamplingStrategy: boolean;
  hasSubstantiveMethodJustification: boolean;
  justificationStatus?: MethodJustificationStatus;
  justificationSummary: string;
  methodsAnchorQuote?: string;
  methodsPage?: number;
  methodsYPercent?: number;
}

export interface EvaluationResult {
  scores: {
    ao1_knowledge: CriterionResult;
    ao2_observation: CriterionResult;
    ao2_organisation: CriterionResult;
    ao2_analysis: CriterionResult;
    ao3_conclusion: CriterionResult;
  };
  total_score: number;
  word_counts: {
    evaluated_payload: number;
    excluded_ancillaries: number;
    raw_file_extract: number;
    word_limit?: number;
    warning_word_limit?: number;
    is_in_warning_zone?: boolean;
    is_overshoot?: boolean;
    overshoot_by?: number;
    overshoot_page?: number;
    cutoff_anchor_quote?: string;
    breakdown?: {
      bodyWords: number;
      includedAnnotationWords: number;
      excludedShortAnnotationWords: number;
      excludedHeadingWords: number;
      excludedFigureTitleWords: number;
      excludedTableWords: number;
      excludedReferenceWords: number;
      excludedMetaWords: number;
    };
    category_breakdown?: WordCountCategoryBreakdown;
    classification_source?: 'llm_verified' | 'heuristic';
    block_classifications?: Record<string, BlockClassificationEntry>;
    manual_block_overrides?: Record<string, WordCountBlockDecision>;
    median_body_font_size?: number;
  };
  moderator_executive_summary: string;
  section_completeness?: SectionCompletenessMap;
  hypothesis_audit?: HypothesisAudit;
  methodology_audit?: MethodologyAudit;
}

export interface ComparativeCriterionResult {
  cwk1_score: number;
  cwk1_www: string[];
  cwk1_ebi: string[];
  cwk2_score: number;
  cwk2_www: string[];
  cwk2_ebi: string[];
  comparative_feedback: string;
}

export interface ComparativeEvaluationResult {
  cwk1_total_score: number;
  cwk2_total_score: number;
  moderator_executive_summary: string;
  academic_integrity_report: string;
  criteria: {
    ao1_knowledge: ComparativeCriterionResult;
    ao2_observation: ComparativeCriterionResult;
    ao2_organisation: ComparativeCriterionResult;
    ao2_analysis: ComparativeCriterionResult;
    ao3_conclusion: ComparativeCriterionResult;
  };
}

// Added StudentSubmission schema with Firebase Storage PDF tracking
export interface StudentSubmission {
  id?: string;
  candidateName: string;
  className: string;
  assignmentName: string;
  status: 'Draft' | 'Final';

  // Draft Stage Data
  draftEvaluation?: EvaluationResult;
  draftTeacherScores?: Record<string, number>;
  draftPdfUrl?: string;       // Persistent Firebase Storage Download URL
  draftStoragePath?: string;  // Storage ref path (for deleting/replacing)

  // Final Stage Data
  finalEvaluation?: EvaluationResult;
  finalTeacherScores?: Record<string, number>;
  finalPdfUrl?: string;       // Persistent Firebase Storage Download URL
  finalStoragePath?: string;  // Storage ref path (for deleting/replacing)

  // Draft vs Final Comparison Data
  comparativeEvaluation?: ComparativeEvaluationResult;

  updatedAt?: string;
}