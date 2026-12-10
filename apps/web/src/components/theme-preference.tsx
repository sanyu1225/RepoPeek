"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { storageKey } from "@/lib/theme";
const choices = ["system", "light", "dark"] as const;
type Theme = (typeof choices)[number];

export function ThemePreference() {
  const t = useTranslations("Navigation");
  const [theme, setTheme] = useState<Theme>("system");

  useEffect(() => {
    const current = document.documentElement.dataset.theme;
    if (current === "light" || current === "dark") setTheme(current);
  }, []);

  function changeTheme(next: Theme) {
    setTheme(next);
    if (next === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = next;

    try {
      localStorage.setItem(storageKey, next);
    } catch {
      // The selected theme still applies if storage is disabled.
    }
  }

  return (
    <label className="theme-picker">
      <span className="screen-reader">{t("theme")}</span>
      <select value={theme} onChange={(event) => changeTheme(event.currentTarget.value as Theme)}>
        {choices.map((choice) => (
          <option value={choice} key={choice}>
            {t(choice)}
          </option>
        ))}
      </select>
    </label>
  );
}
