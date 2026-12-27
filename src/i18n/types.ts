import type { CommandsTranslationKey } from "./locales/en/commands";
import type { CommonTranslationKey } from "./locales/en/common";
import type { CoreTranslationKey } from "./locales/en/core";
import type { GitTranslationKey } from "./locales/en/git";
import type { SettingsTranslationKey } from "./locales/en/settings";

export type LocalePreference = "system" | "en" | "zh-CN";

export type ResolvedLocale = "en" | "zh-CN";

export type TranslationNamespace =
  | "common"
  | "core"
  | "git"
  | "commands"
  | "settings";

export type TranslationKey =
  | CommonTranslationKey
  | CoreTranslationKey
  | GitTranslationKey
  | CommandsTranslationKey
  | SettingsTranslationKey;

export type TranslationParams = Record<string, string | number>;

export type TranslationDictionary = Readonly<Record<TranslationKey, string>>;

export type TranslateFn = (
  key: TranslationKey,
  params?: TranslationParams,
) => string;

export interface I18nHookValue {
  locale: ResolvedLocale;
  preference: LocalePreference;
  setPreference: (preference: LocalePreference) => void;
  t: TranslateFn;
}

export type {
  CommandsTranslationKey,
  CommonTranslationKey,
  CoreTranslationKey,
  GitTranslationKey,
  SettingsTranslationKey,
};
