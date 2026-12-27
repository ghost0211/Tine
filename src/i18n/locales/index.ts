import type {
  ResolvedLocale,
  TranslationDictionary,
  TranslationNamespace,
} from "../types";
import { enCommands } from "./en/commands";
import { enCommon } from "./en/common";
import { enCore } from "./en/core";
import { enGit } from "./en/git";
import { enSettings } from "./en/settings";
import { zhCNCommands } from "./zh-CN/commands";
import { zhCNCommon } from "./zh-CN/common";
import { zhCNCore } from "./zh-CN/core";
import { zhCNGit } from "./zh-CN/git";
import { zhCNSettings } from "./zh-CN/settings";

export const NAMESPACED_MESSAGES: Readonly<
  Record<ResolvedLocale, Readonly<Record<TranslationNamespace, Readonly<Record<string, string>>>>>
> = {
  en: {
    common: enCommon,
    core: enCore,
    git: enGit,
    commands: enCommands,
    settings: enSettings,
  },
  "zh-CN": {
    common: zhCNCommon,
    core: zhCNCore,
    git: zhCNGit,
    commands: zhCNCommands,
    settings: zhCNSettings,
  },
};

export const EN_MESSAGES: TranslationDictionary = {
  ...enCommon,
  ...enCore,
  ...enGit,
  ...enCommands,
  ...enSettings,
};

export const ZH_CN_MESSAGES: TranslationDictionary = {
  ...zhCNCommon,
  ...zhCNCore,
  ...zhCNGit,
  ...zhCNCommands,
  ...zhCNSettings,
};

export const MESSAGES_BY_LOCALE: Readonly<Record<ResolvedLocale, TranslationDictionary>> = {
  en: EN_MESSAGES,
  "zh-CN": ZH_CN_MESSAGES,
};
