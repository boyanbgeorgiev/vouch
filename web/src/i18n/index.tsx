// SPDX-License-Identifier: AGPL-3.0-or-later
// All user-facing text goes through t(key) (CLAUDE.md rule 8). Languages: bg, en (SPEC §9.8).
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import bg from "./bg.json";
import en from "./en.json";
import stageBg from "./stage.bg.json";
import stageEn from "./stage.en.json";

export type Lang = "bg" | "en";
export const LANGS: Lang[] = ["bg", "en"];
// the stage's texts (D-11) are in their own files: they are many and change together
const DICTS: Record<Lang, Record<string, string>> = { bg: { ...bg, ...stageBg }, en: { ...en, ...stageEn } };
const STORAGE_KEY = "pasport.lang";

export function detectLang(): Lang {
  // ?lang= wins and is not stored: the deck's walk-through (D-14) opens the pages in the deck's language
  const asked = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("lang");
  if (asked === "bg" || asked === "en") return asked;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "bg" || stored === "en") return stored;
  } catch {
    /* storage may be blocked */
  }
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("bg") ? "bg" : "en";
}

export type Params = Record<string, string | number>;

export function translate(lang: Lang, key: string, params?: Params): string {
  let text = DICTS[lang][key] ?? DICTS.en[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) text = text.split(`{${k}}`).join(String(v));
  return text;
}

export interface I18n {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: string, params?: Params) => string;
  /** number with a fixed count of decimals, in the language's format */
  num: (value: number | null | undefined, digits?: number) => string;
  dateTime: (unix: number) => string;
  dateTimeUtc: (unix: number) => string;
  date: (unix: number) => string;
  time: (unix: number) => string;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectLang);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = translate(lang, "app.title");
  }, [lang]);
  const value = useMemo<I18n>(() => {
    const locale = lang === "bg" ? "bg-BG" : "en-GB";
    const stamp = (unix: number, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, opts).format(new Date(unix * 1000));
    return {
      lang,
      setLang,
      t: (key, params) => translate(lang, key, params),
      num: (value, digits = 1) =>
        value === null || value === undefined || Number.isNaN(value)
          ? "—"
          : new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value),
      dateTime: (u) => stamp(u, { dateStyle: "short", timeStyle: "medium" }),
      dateTimeUtc: (u) => stamp(u, { dateStyle: "short", timeStyle: "medium", timeZone: "UTC" }),
      date: (u) => stamp(u, { dateStyle: "short" }),
      time: (u) => stamp(u, { timeStyle: "medium" }),
    };
  }, [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("I18nProvider is missing");
  return v;
}
