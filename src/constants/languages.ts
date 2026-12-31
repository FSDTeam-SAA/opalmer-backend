// Every language the app knows. Only OFFERED_LANGUAGES below can be chosen;
// the rest stay here so accounts that saved one earlier remain valid and the
// language a message was written in can be named. `google` is the Cloud Translation (NMT) code; an entry without
// one is not offered by Google and falls back to the AI translator, where
// accuracy is limited (`quality: 'limited'`).
export type LanguageQuality = 'full' | 'basic' | 'limited';
type LanguageEntry = { name: string; google?: string; quality: LanguageQuality; rtl?: true };

const table = {
  en: { name: 'English', google: 'en', quality: 'full' },
  'en-GB': { name: 'English (UK)', google: 'en', quality: 'full' },
  es: { name: 'Spanish', google: 'es', quality: 'full' },
  fr: { name: 'French', google: 'fr', quality: 'full' },
  pt: { name: 'Portuguese', google: 'pt', quality: 'full' },
  ar: { name: 'Arabic', google: 'ar', quality: 'full', rtl: true },
  zh: { name: 'Chinese (Simplified)', google: 'zh-CN', quality: 'full' },
  vi: { name: 'Vietnamese', google: 'vi', quality: 'full' },
  ht: { name: 'Haitian Creole', google: 'ht', quality: 'basic' },
  ko: { name: 'Korean', google: 'ko', quality: 'full' },
  ja: { name: 'Japanese', google: 'ja', quality: 'full' },
  de: { name: 'German', google: 'de', quality: 'full' },
  ru: { name: 'Russian', google: 'ru', quality: 'full' },
  it: { name: 'Italian', google: 'it', quality: 'full' },
  tl: { name: 'Tagalog', google: 'tl', quality: 'full' },
  sw: { name: 'Swahili', google: 'sw', quality: 'full' },
  yo: { name: 'Yoruba', google: 'yo', quality: 'basic' },
  ha: { name: 'Hausa', google: 'ha', quality: 'basic' },
  ig: { name: 'Igbo', google: 'ig', quality: 'basic' },
  am: { name: 'Amharic', google: 'am', quality: 'basic' },
  so: { name: 'Somali', google: 'so', quality: 'basic' },
  om: { name: 'Oromo', google: 'om', quality: 'basic' },
  zu: { name: 'Zulu', google: 'zu', quality: 'full' },
  xh: { name: 'Xhosa', google: 'xh', quality: 'basic' },
  af: { name: 'Afrikaans', google: 'af', quality: 'full' },
  ak: { name: 'Twi', google: 'ak', quality: 'basic' },
  wo: { name: 'Wolof', quality: 'limited' },
  ff: { name: 'Fulani', google: 'ff', quality: 'basic' },
  ln: { name: 'Lingala', google: 'ln', quality: 'basic' },
  rw: { name: 'Kinyarwanda', google: 'rw', quality: 'basic' },
  rn: { name: 'Kirundi', google: 'rn', quality: 'basic' },
  sn: { name: 'Shona', google: 'sn', quality: 'basic' },
  st: { name: 'Sesotho', google: 'st', quality: 'basic' },
  tn: { name: 'Setswana', google: 'tn', quality: 'basic' },
  ti: { name: 'Tigrinya', google: 'ti', quality: 'basic' },
  bm: { name: 'Bambara', google: 'bm', quality: 'basic' },
  ee: { name: 'Ewe', google: 'ee', quality: 'basic' },
  lg: { name: 'Luganda', google: 'lg', quality: 'basic' },
  ny: { name: 'Chichewa', google: 'ny', quality: 'basic' },
  mg: { name: 'Malagasy', google: 'mg', quality: 'basic' },
  ber: { name: 'Tamazight', quality: 'limited' },
  pcm: { name: 'Nigerian Pidgin', quality: 'limited' },
  kri: { name: 'Krio', google: 'kri', quality: 'basic' },
  ki: { name: 'Kikuyu', quality: 'limited' },
  bn: { name: 'Bengali (Bangla)', google: 'bn', quality: 'full' },
  ur: { name: 'Urdu', google: 'ur', quality: 'full', rtl: true },
  hi: { name: 'Hindi', google: 'hi', quality: 'full' },
  pa: { name: 'Punjabi', google: 'pa', quality: 'full' },
  ta: { name: 'Tamil', google: 'ta', quality: 'full' },
  te: { name: 'Telugu', google: 'te', quality: 'full' },
  gu: { name: 'Gujarati', google: 'gu', quality: 'full' },
  mr: { name: 'Marathi', google: 'mr', quality: 'full' },
  ml: { name: 'Malayalam', google: 'ml', quality: 'full' },
  kn: { name: 'Kannada', google: 'kn', quality: 'full' },
  or: { name: 'Odia', google: 'or', quality: 'basic' },
  as: { name: 'Assamese', google: 'as', quality: 'basic' },
  sd: { name: 'Sindhi', google: 'sd', quality: 'basic', rtl: true },
  ps: { name: 'Pashto', google: 'ps', quality: 'basic', rtl: true },
  bal: { name: 'Balochi', quality: 'limited', rtl: true },
  skr: { name: 'Saraiki', quality: 'limited', rtl: true },
  ks: { name: 'Kashmiri', quality: 'limited', rtl: true },
  bho: { name: 'Bhojpuri', google: 'bho', quality: 'basic' },
  mai: { name: 'Maithili', google: 'mai', quality: 'basic' },
  sat: { name: 'Santali', quality: 'limited' },
  ne: { name: 'Nepali', google: 'ne', quality: 'full' },
} satisfies Record<string, LanguageEntry>;

export type SupportedLanguage = keyof typeof table;
export const LANGUAGES: Readonly<Record<SupportedLanguage, LanguageEntry>> = Object.freeze(table);
export const SUPPORTED_LANGUAGES = Object.freeze(Object.keys(table) as SupportedLanguage[]);

/**
 * The languages people can choose, in GET /message/languages. The app and
 * dashboard follow this list, so adding a code here is enough to offer it.
 */
export const OFFERED_LANGUAGES: readonly SupportedLanguage[] = Object.freeze(['en', 'es', 'fr', 'af'] as SupportedLanguage[]);
export const isOfferedLanguage = (code: unknown): code is SupportedLanguage => (OFFERED_LANGUAGES as readonly unknown[]).includes(code);
/** What a person reads: their saved language, or English when it is not offered. */
export const readerLanguage = (saved: unknown): SupportedLanguage => (isOfferedLanguage(saved) ? saved : 'en');
export const languageNames = () => Object.fromEntries(SUPPORTED_LANGUAGES.map((code) => [code, LANGUAGES[code].name]));

export const languageList = () => OFFERED_LANGUAGES.map((code) => ({
  code, name: LANGUAGES[code].name, quality: LANGUAGES[code].quality, rtl: LANGUAGES[code].rtl === true,
}));

/** Maps a detected provider code (zh-CN, fil, en-US...) to one of our codes; '' when unknown. */
export const normalizeLanguageCode = (raw: unknown): SupportedLanguage | '' => {
  if (typeof raw !== 'string') return '';
  const code = raw.trim();
  if ((SUPPORTED_LANGUAGES as readonly string[]).includes(code)) return code as SupportedLanguage;
  const base = code.toLowerCase().split(/[-_]/)[0];
  const alias = ({ fil: 'tl', tw: 'ak', zgh: 'ber', ory: 'or', nso: '' } as Record<string, string>)[base] ?? base;
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(alias) ? alias as SupportedLanguage : '';
};
