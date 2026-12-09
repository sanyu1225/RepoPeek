import type { Metadata } from "next";
import en from "./en.json";
import zhTW from "./zh-TW.json";

export type Locale = "en" | "zh-TW";
export const dictionaries: Record<Locale, typeof en> = { en, "zh-TW": zhTW };
export const localePaths = { en: "/", "zh-TW": "/zh-TW/" } satisfies Record<Locale, string>;

export function localizedMetadata(locale: Locale): Metadata {
  const { title, description } = dictionaries[locale].Meta;
  return {
    title,
    description,
    icons: { icon: "/repopeek-icon.svg" },
    openGraph: { title, description, type: "website", locale: locale === "en" ? "en_US" : "zh_TW" },
  };
}
