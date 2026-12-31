export const LIBRARY_GRADES = ['PK', 'K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] as const;
export const LIBRARY_SUBJECTS = ['math', 'science', 'social_studies', 'ela'] as const;
export const LIBRARY_TYPES = ['video', 'worksheet', 'passage', 'tutorial', 'activity', 'game', 'practice', 'assessment', 'guide', 'exemplar', 'link', 'lesson_plan', 'rubric', 'anchor_chart', 'presentation', 'strategy'] as const;
// Academic frameworks and the library subjects each one covers.
export const FRAMEWORK_SUBJECTS = {
  teks: ['math', 'science', 'social_studies', 'ela'], ccss: ['math', 'ela'], ngss: ['science'], c3: ['social_studies'],
} as const;
export const LIBRARY_FRAMEWORKS = ['teks', 'ccss', 'ngss', 'c3'] as const;
// The six exemplar tabs. Each belongs to a resource of type "exemplar".
export const EXEMPLAR_KINDS = ['teacher', 'step_by_step', 'annotated', 'video', 'student', 'error_analysis'] as const;
// How strong a piece of student work is.
export const EXEMPLAR_LEVELS = ['below', 'approaching', 'meets', 'exceeds'] as const;
// "Student Support & Differentiation": four sections and what each one holds.
export const SUPPORT_SECTIONS = {
  eb: ['vocabulary', 'sentence_stems', 'bilingual', 'proficiency_scaffolds', 'oral_language'],
  sped: ['accommodations', 'modifications', 'specially_designed_instruction', 'iep_goals', 'assistive_technology'],
  differentiation: ['scaffolding', 'flexible_grouping', 'multiple_approaches', 'universal_design', 'accessible_assignments'],
  intervention: ['progress_monitoring', 'intervention_resources', 'performance_tracking', 'instructional_adjustments'],
} as const;
export const LIBRARY_SUPPORTS = ['eb', 'sped', 'differentiation', 'intervention'] as const;
export const SUPPORT_ITEMS: readonly string[] = Object.values(SUPPORT_SECTIONS).flat();
// English language proficiency levels (Texas ELPS, 19 TAC 120). None means every level.
export const LANGUAGE_LEVELS = ['pre_production', 'beginning', 'intermediate', 'high_intermediate', 'advanced'] as const;
// Private: only the owner. School: the owner's school. Everyone: all schools.
export const LIBRARY_VISIBILITY = ['private', 'school', 'everyone'] as const;
export const LIBRARY_AUDIENCE = ['student', 'parent', 'teacher'] as const;
export const LIBRARY_STATUS = ['draft', 'pending', 'published', 'rejected'] as const;
export type LibrarySubject = (typeof LIBRARY_SUBJECTS)[number];

/** Accepts "Pre-K", "pk", "Kindergarten", 0, "Grade 3"... */
export const libraryGrade = (raw: unknown): string | null => {
  const text = String(raw ?? '').trim().toLowerCase().replace(/^grade\s*/, '');
  if (/^(pk|pre-?\s?k|-1)$/.test(text)) return 'PK';
  if (/^(k|kg|kindergarten|0)$/.test(text)) return 'K';
  return /^([1-9]|1[0-2])$/.test(text) ? text : null;
};

/** Classes store a free-text subject; the library has exactly four. */
export const librarySubject = (raw: unknown): LibrarySubject | null => {
  const text = String(raw ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (!text) return null;
  if (/social|histor|geograph|civic|government|econom/.test(text)) return 'social_studies';
  if (/math|algebra|geometry|calculus|statistic|arithmetic/.test(text)) return 'math';
  if (/scien|biolog|chemis|physics/.test(text)) return 'science';
  if (/\bela\b|english|reading|writing|language arts|literature|phonics|spelling|grammar/.test(text)) return 'ela';
  return null;
};
