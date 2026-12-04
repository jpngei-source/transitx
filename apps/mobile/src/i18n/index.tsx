// Minimal translation layer. All user-facing text lives in these dictionaries, so adding
// a language needs no code changes. English and Kiswahili ship first.

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { getLocales } from "expo-localization";
import { en, type Strings } from "./en";
import { sw } from "./sw";

export type Language = "en" | "sw";
const dictionaries: Record<Language, Strings> = { en, sw };

export const languageNames: Record<Language, string> = { en: "English", sw: "Kiswahili" };

function deviceLanguage(): Language {
  const code = getLocales()[0]?.languageCode;
  return code === "sw" ? "sw" : "en";
}

type I18n = { t: Strings; language: Language; setLanguage: (l: Language) => void };
const I18nContext = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(deviceLanguage);
  const value = useMemo(() => ({ t: dictionaries[language], language, setLanguage }), [language]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside I18nProvider");
  return ctx;
}
