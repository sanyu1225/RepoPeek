"use client";

import type { Locale } from "@/i18n/config";

const names = { en: "English", "zh-TW": "繁體中文", "zh-CN": "简体中文" } satisfies Record<Locale, string>;

type Props = {
  locale: Locale;
  label: string;
  paths: Record<Locale, string>;
};

export function LanguagePicker({ locale, label, paths }: Props) {
  return (
    <select className="language-picker" aria-label={label} value={locale}
      onChange={event => {
        const next = event.currentTarget.value as Locale;
        const url = new URL(window.location.href);
        url.pathname = paths[next];
        url.searchParams.set("lang", next);
        window.location.assign(url);
      }}>
      {Object.keys(paths).map(key => (
        <option key={key} value={key} lang={key}>{names[key as Locale]}</option>
      ))}
    </select>
  );
}
