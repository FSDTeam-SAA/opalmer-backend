// Language codes a user may save as their preference. Keep this list in sync
// with `opalmer_frontend/lib/core/widgets/language_preference_screen.dart`.
// Adding a language later only needs a new code here and a label in the app.
export const SUPPORTED_LANGUAGES = Object.freeze([
  'en',
  'en-GB',
  'bn',
  'fr',
  'de',
  'zh',
  'ja',
  'ko',
  'ru',
  'it',
  'es',
] as const);

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
