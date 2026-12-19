// Piper voices by language and gender. Mirrors backend/src/services/dub/voices.ts,
// which does the actual voicing; an empty list means that gender is not available.
export const VOICE_MAPPING: Record<
  string,
  { male: string[]; female: string[] }
> = {
  en: { male: ['en_US-ryan-medium'], female: ['en_US-lessac-medium'] },
  es: { male: ['es_ES-davefx-medium'], female: ['es_AR-daniela-high'] },
  fr: { male: ['fr_FR-tom-medium'], female: ['fr_FR-siwis-medium'] },
  de: { male: ['de_DE-thorsten-medium'], female: ['de_DE-kerstin-medium'] },
  it: { male: ['it_IT-riccardo-x_low'], female: ['it_IT-paola-medium'] },
  pt: { male: ['pt_BR-faber-medium'], female: [] },
  ja: {
    male: ['ja_JP-hi_fi_captain-medium'],
    female: ['ja_JP-hi_fi_captain-medium'],
  },
  ko: { male: [], female: ['ko_KR-kss-medium'] },
  zh: { male: [], female: ['zh_CN-huayan-medium'] },
  ar: { male: ['ar_JO-kareem-medium'], female: [] },
  hi: { male: ['hi_IN-pratham-medium'], female: ['hi_IN-priyamvada-medium'] },
  tr: { male: ['tr_TR-dfki-medium'], female: [] },
  ru: { male: ['ru_RU-dmitri-medium'], female: ['ru_RU-irina-medium'] },
  pl: { male: ['pl_PL-darkman-medium'], female: ['pl_PL-gosia-medium'] },
  nl: { male: ['nl_NL-pim-medium'], female: ['nl_BE-nathalie-medium'] },
};

// Popular languages list for the UI
export const POPULAR_LANGUAGES = [
  { code: 'en', name: 'English', flag: '🇺🇸' },
  { code: 'es', name: 'Spanish', flag: '🇪🇸' },
  { code: 'fr', name: 'French', flag: '🇫🇷' },
  { code: 'de', name: 'German', flag: '🇩🇪' },
  { code: 'it', name: 'Italian', flag: '🇮🇹' },
  { code: 'pt', name: 'Portuguese', flag: '🇵🇹' },
  { code: 'ja', name: 'Japanese', flag: '🇯🇵' },
  { code: 'ko', name: 'Korean', flag: '🇰🇷' },
  { code: 'zh', name: 'Chinese', flag: '🇨🇳' },
  { code: 'ar', name: 'Arabic', flag: '🇸🇦' },
  { code: 'hi', name: 'Hindi', flag: '🇮🇳' },
  { code: 'tr', name: 'Turkish', flag: '🇹🇷' },
  { code: 'ru', name: 'Russian', flag: '🇷🇺' },
  { code: 'pl', name: 'Polish', flag: '🇵🇱' },
  { code: 'nl', name: 'Dutch', flag: '🇳🇱' },
];

/**
 * Get the best voice ID for a given language and gender
 * @param languageCode - ISO language code (e.g., 'en', 'es')
 * @param gender - 'male' or 'female'
 * @returns Piper voice name
 */
export const getVoiceId = (
  languageCode: string,
  gender: 'male' | 'female'
): string => {
  const voiceOptions = VOICE_MAPPING[languageCode];

  if (!voiceOptions) {
    // Fallback to English if language not supported
    return VOICE_MAPPING.en[gender][0];
  }

  const voices = voiceOptions[gender];

  if (!voices || voices.length === 0) {
    // If no voices for the requested gender, try the opposite gender
    const fallbackVoices = voiceOptions[gender === 'male' ? 'female' : 'male'];
    if (fallbackVoices && fallbackVoices.length > 0) {
      return fallbackVoices[0];
    }
    // Ultimate fallback to English
    return VOICE_MAPPING.en[gender][0];
  }

  // Return the first (usually best) voice for the language and gender
  return voices[0];
};

/**
 * Check if a language supports a specific gender
 * @param languageCode - ISO language code
 * @param gender - 'male' or 'female'
 * @returns boolean indicating if the combination is supported
 */
export const isGenderSupportedForLanguage = (
  languageCode: string,
  gender: 'male' | 'female'
): boolean => {
  const voiceOptions = VOICE_MAPPING[languageCode];
  return (
    voiceOptions && voiceOptions[gender] && voiceOptions[gender].length > 0
  );
};
