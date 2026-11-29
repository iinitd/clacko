import { useMemo } from "react";
import { usePreferencesStore, type LanguagePreference } from "../stores/preferences-store";
import { en, type MessageKey } from "./en";
import { zh } from "./zh";

export type Language = "en" | "zh";
export type { LanguagePreference, MessageKey };

const dictionaries: Record<Language, Record<MessageKey, string>> = { en, zh };

function deviceLanguage(): Language {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale ?? "";
    return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
  } catch {
    return "en";
  }
}

export function resolveLanguage(preference: LanguagePreference): Language {
  return preference === "system" ? deviceLanguage() : preference;
}

export function currentLanguage(): Language {
  return resolveLanguage(usePreferencesStore.getState().language);
}

function format(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

export function translate(language: Language, key: MessageKey, params?: Record<string, string | number>): string {
  const template = dictionaries[language][key] ?? dictionaries.en[key] ?? key;
  return format(template, params);
}

/** Translator for code outside React (alerts, toasts, store labels). */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return translate(currentLanguage(), key, params);
}

export function useI18n() {
  const preference = usePreferencesStore((state) => state.language);
  const language = resolveLanguage(preference);
  const translator = useMemo(
    () => (key: MessageKey, params?: Record<string, string | number>) =>
      translate(language, key, params),
    [language],
  );
  return { t: translator, language, preference };
}
