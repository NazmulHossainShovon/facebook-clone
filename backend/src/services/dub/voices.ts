// Piper voices used for each dub language (https://huggingface.co/rhasspy/piper-voices).
// Keep in sync with nextapp/app/lib/voice-mapping.ts, which drives the language picker.
// Some languages only have one gender; the other falls back to it.

export type VoiceGender = "male" | "female";

interface PiperVoice {
  name: string;
  // For voices with several speakers in one model
  speaker?: number;
}

export const DUB_VOICES: Record<string, Partial<Record<VoiceGender, PiperVoice>>> = {
  en: { female: { name: "en_US-lessac-medium" }, male: { name: "en_US-ryan-medium" } },
  es: { female: { name: "es_AR-daniela-high" }, male: { name: "es_ES-davefx-medium" } },
  fr: { female: { name: "fr_FR-siwis-medium" }, male: { name: "fr_FR-tom-medium" } },
  de: { female: { name: "de_DE-kerstin-medium" }, male: { name: "de_DE-thorsten-medium" } },
  it: { female: { name: "it_IT-paola-medium" }, male: { name: "it_IT-riccardo-x_low" } },
  pt: { male: { name: "pt_BR-faber-medium" } },
  ja: {
    female: { name: "ja_JP-hi_fi_captain-medium", speaker: 0 },
    male: { name: "ja_JP-hi_fi_captain-medium", speaker: 1 },
  },
  ko: { female: { name: "ko_KR-kss-medium" } },
  zh: { female: { name: "zh_CN-huayan-medium" } },
  ar: { male: { name: "ar_JO-kareem-medium" } },
  hi: { female: { name: "hi_IN-priyamvada-medium" }, male: { name: "hi_IN-pratham-medium" } },
  tr: { male: { name: "tr_TR-dfki-medium" } },
  ru: { female: { name: "ru_RU-irina-medium" }, male: { name: "ru_RU-dmitri-medium" } },
  pl: { female: { name: "pl_PL-gosia-medium" }, male: { name: "pl_PL-darkman-medium" } },
  nl: { female: { name: "nl_BE-nathalie-medium" }, male: { name: "nl_NL-pim-medium" } },
};

export const isSupportedDubLanguage = (language: string): boolean =>
  Object.prototype.hasOwnProperty.call(DUB_VOICES, language);

/**
 * The voice for a language and gender, falling back to the other gender
 */
export const getDubVoice = (language: string, gender: VoiceGender): PiperVoice => {
  const voices = DUB_VOICES[language];
  if (!voices) throw new Error(`Unsupported dub language: ${language}`);
  const voice = voices[gender] ?? voices[gender === "male" ? "female" : "male"];
  if (!voice) throw new Error(`No voice for dub language: ${language}`);
  return voice;
};
