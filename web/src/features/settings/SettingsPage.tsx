import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../lib/api-client";
import { authSessionQueryKey } from "../auth/context/AuthProvider";
import { getUserLanguagePreference, getUserThemePreference, updateUserLanguagePreference, updateUserThemePreference } from "../auth/api/auth.api";
import { useLanguage, LocalizedText, type Language } from "../../app/providers/LanguageProvider";
import { useTheme } from "../../app/providers/ThemeProvider";
import type { ThemePreference } from "../../app/providers/theme-preference";
import "./settings.css";

export default function SettingsPage() {
  const { language, setLanguage, t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const queryClient = useQueryClient();
  const previousLanguage = useRef<Language>(language);
  const [error, setError] = useState("");
  const [themeError, setThemeError] = useState("");
  const preferenceQuery = useQuery({
    queryKey: ["auth", "language"],
    queryFn: getUserLanguagePreference,
    retry: false,
  });
  const themeQuery = useQuery({
    queryKey: ["auth", "theme"],
    queryFn: getUserThemePreference,
    retry: false,
  });
  const previousTheme = useRef<ThemePreference>(theme);

  useEffect(() => {
    if (preferenceQuery.data?.language) {
      setLanguage(preferenceQuery.data.language);
      previousLanguage.current = preferenceQuery.data.language;
    }
  }, [preferenceQuery.data?.language, setLanguage]);

  useEffect(() => {
    if (themeQuery.data?.theme) {
      setTheme(themeQuery.data.theme);
      previousTheme.current = themeQuery.data.theme;
    }
  }, [themeQuery.data?.theme, setTheme]);

  const updateMutation = useMutation({
    mutationFn: updateUserLanguagePreference,
    onSuccess: ({ language: savedLanguage }) => {
      setLanguage(savedLanguage);
      previousLanguage.current = savedLanguage;
      setError("");
      queryClient.setQueryData(["auth", "language"], { language: savedLanguage });
      queryClient.setQueryData<{
        user: { id: string; fullName: string; email: string; language: Language };
        membership: { role: string; business: { id: string; name: string } };
      }>(authSessionQueryKey, (current) => current ? {
        ...current,
        user: { ...current.user, language: savedLanguage },
      } : current);
    },
    onError: (cause) => {
      setLanguage(previousLanguage.current);
      setError(cause instanceof ApiError ? t(cause.message) : t("Unable to save your language preference. Please try again."));
    },
  });

  const updateThemeMutation = useMutation({
    mutationFn: updateUserThemePreference,
    onSuccess: ({ theme: savedTheme }) => {
      setTheme(savedTheme);
      previousTheme.current = savedTheme;
      setThemeError("");
      queryClient.setQueryData(["auth", "theme"], { theme: savedTheme });
      queryClient.setQueryData<{
        user: { id: string; fullName: string; email: string; language: Language; theme: ThemePreference };
        membership: { role: string; business: { id: string; name: string } };
      }>(authSessionQueryKey, (current) => current ? {
        ...current,
        user: { ...current.user, theme: savedTheme },
      } : current);
    },
    onError: (cause) => {
      setTheme(previousTheme.current);
      setThemeError(cause instanceof ApiError ? t(cause.message) : t("Unable to save your theme preference. Please try again."));
    },
  });

  function chooseLanguage(next: Language) {
    if (next === language || updateMutation.isPending) return;
    previousLanguage.current = language;
    setLanguage(next);
    setError("");
    updateMutation.mutate(next);
  }

  function chooseTheme(next: ThemePreference) {
    if (next === theme || updateThemeMutation.isPending) return;
    previousTheme.current = theme;
    setTheme(next);
    setThemeError("");
    updateThemeMutation.mutate(next);
  }

  return (
    <div className="settings-page">
      <header className="page-heading">
        <div>
          <h1>{t("Settings")}</h1>
          <p>{t("Manage your account preferences.")}</p>
        </div>
      </header>
      <section className="settings-preferences" aria-labelledby="personal-preferences-title">
        <h2 id="personal-preferences-title">{t("Personal Preferences")}</h2>
        <div className="settings-card" aria-labelledby="language-settings-title">
          <div>
            <h3 id="language-settings-title">{t("Language preference")}</h3>
            <p>{t("Choose the language used in GarmentBiz.")}</p>
          </div>
          <label htmlFor="settings-language">{t("Language")}</label>
          <select
            id="settings-language"
            value={language}
            disabled={preferenceQuery.isPending || updateMutation.isPending}
            onChange={(event) => chooseLanguage(event.target.value === "am" ? "am" : "en")}
          >
            <option value="en"><LocalizedText text={"English"} /></option>
            <option value="am">አማርኛ</option>
          </select>
          {preferenceQuery.isPending && <p role="status">{t("Loading…")}</p>}
          {updateMutation.isPending && <p role="status">{t("Saving…")}</p>}
          {preferenceQuery.isError && (
            <p className="settings-error" role="alert">
              {t("Unable to load your saved language preference.")}
              <button type="button" onClick={() => void preferenceQuery.refetch()}>{t("Retry")}</button>
            </p>
          )}
          {error && <p className="settings-error" role="alert">{error}</p>}
          {updateMutation.isSuccess && !error && !updateMutation.isPending && (
            <p className="settings-success" role="status" aria-live="polite">{t("Your language preference has been saved.")}</p>
          )}
        </div>
        <section className="settings-section" aria-labelledby="appearance-title">
          <h2 id="appearance-title">{t("Appearance")}</h2>
          <div className="settings-card" aria-labelledby="theme-settings-title">
            <div>
              <h3 id="theme-settings-title">{t("Theme preference")}</h3>
              <p>{t("Choose how GarmentBiz looks on your devices.")}</p>
            </div>
            <label htmlFor="settings-theme">{t("Theme preference")}</label>
            <select
              id="settings-theme"
              value={theme}
              disabled={themeQuery.isPending || updateThemeMutation.isPending}
              onChange={(event) => chooseTheme(event.target.value as ThemePreference)}
            >
              <option value="LIGHT">{t("Light")}</option>
              <option value="DARK">{t("Dark")}</option>
              <option value="SYSTEM">{t("System")}</option>
            </select>
            <p className="settings-theme-description">{t(theme === "LIGHT"
              ? "Always use a light appearance."
              : theme === "DARK"
                ? "Always use a dark appearance."
                : "Match your operating system's appearance.")}</p>
            {themeQuery.isPending && <p role="status">{t("Loading…")}</p>}
            {updateThemeMutation.isPending && <p role="status">{t("Saving…")}</p>}
            {themeQuery.isError && (
              <p className="settings-error" role="alert">
                {t("Unable to load your saved theme preference.")}
                <button type="button" onClick={() => void themeQuery.refetch()}>{t("Retry")}</button>
              </p>
            )}
            {themeError && <p className="settings-error" role="alert">{themeError}</p>}
            {updateThemeMutation.isSuccess && !themeError && !updateThemeMutation.isPending && (
              <p className="settings-success" role="status" aria-live="polite">{t("Your theme preference has been saved.")}</p>
            )}
          </div>
        </section>
      </section>
    </div>
  );
}
