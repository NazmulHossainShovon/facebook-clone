"use client";

// The dashboard in Bangla or English. The English text is the key: t("Orders") gives "অর্ডার" in Bangla,
// and any text not in the dictionary yet stays English instead of showing a broken key.
// Values go in braces: t("{n} in stock", { n: 4 }). Numbers stay in English digits, as prices, phone
// numbers and order codes are usually typed and read that way in Bangladeshi online shops.

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { bn } from "./bn";

export type Lang = "bn" | "en";
const KEY = "pagebot:lang";
/** New owners start in Bangla. */
const DEFAULT_LANG: Lang = "bn";

type Vars = Record<string, string | number>;
export type T = (text: string, vars?: Vars) => string;

/** The language on screen, for code outside components (time ago, the leave-page question). */
let currentLang: Lang = "en";

/** Like t(), for plain functions. Components use useT() instead, so they redraw when the language changes. */
export const tNow: T = (text, vars) => translate(currentLang, text, vars);

function translate(lang: Lang, text: string, vars?: Vars): string {
  const found = lang === "bn" ? bn[text] ?? text : text;
  return vars ? found.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? String(vars[name]) : all)) : found;
}

const Ctx = createContext<{ lang: Lang; setLang: (lang: Lang) => void; t: T }>({
  lang: "en",
  setLang: () => undefined,
  t: (text, vars) => translate("en", text, vars),
});

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  // English on the server's first paint, then the saved choice: the same HTML both sides avoids a mismatch
  const [lang, setLangState] = useState<Lang>("en");
  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    setLangState(saved === "en" || saved === "bn" ? saved : DEFAULT_LANG);
  }, []);
  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // storage blocked: the choice lasts until reload
    }
  }, []);
  currentLang = lang; // before the children draw, so tNow() matches
  const t = useCallback<T>((text, vars) => translate(lang, text, vars), [lang]);
  return (
    <Ctx.Provider value={{ lang, setLang, t }}>
      <div lang={lang} className="contents">
        {children}
      </div>
    </Ctx.Provider>
  );
}

export const useT = () => useContext(Ctx).t;
export const useLang = () => useContext(Ctx);
