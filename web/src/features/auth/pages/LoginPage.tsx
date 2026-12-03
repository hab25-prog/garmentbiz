import { useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiError } from "../../../lib/api-client";
import { useAuth } from "../context/AuthProvider";
import AuthPageLayout from "../components/AuthPageLayout";
import { useLanguage } from "../../../app/providers/LanguageProvider";
import { LanguageSelector } from "../../../app/components/LanguageSelector";
import { requestVerificationEmail } from "../api/auth.api";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function LoginPage() {
  const { login } = useAuth();
  const { t } = useLanguage();
  const submitting = useRef(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [submissionError, setSubmissionError] = useState("");
  const [verificationRequired, setVerificationRequired] = useState(false);
  const [resendPending, setResendPending] = useState(false);
  const [resendMessage, setResendMessage] = useState("");
  const [resendError, setResendError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;

    const normalizedEmail = email.trim();
    const nextEmailError = !EMAIL_PATTERN.test(normalizedEmail) || normalizedEmail.length > 254
      ? "Enter a valid email address."
      : "";
    const nextPasswordError = password.length < 12 || password.length > 128
      ? "Password must be between 12 and 128 characters."
      : "";
    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);
    setSubmissionError("");
    setVerificationRequired(false);
    setResendMessage("");
    setResendError("");
    if (nextEmailError || nextPasswordError) return;

    submitting.current = true;
    setIsSubmitting(true);
    try {
      await login({ email: normalizedEmail, password });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        setVerificationRequired(true);
      }
      setSubmissionError(
        error instanceof ApiError ? error.message : "Unable to sign in right now. Please try again.",
      );
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  }

  async function handleResendVerification() {
    const normalizedEmail = email.trim().toLowerCase();
    if (resendPending || !EMAIL_PATTERN.test(normalizedEmail) || normalizedEmail.length > 254) {
      setResendError("Enter a valid email address above before requesting verification.");
      return;
    }
    setResendPending(true);
    setResendMessage("");
    setResendError("");
    try {
      const result = await requestVerificationEmail(normalizedEmail);
      setResendMessage(result.message);
    } catch (error) {
      setResendError(error instanceof ApiError ? error.message : "We could not process the request right now. Please try again later.");
    } finally {
      setResendPending(false);
    }
  }

  return (
    <AuthPageLayout
      title={t("Welcome back")}
      description={t("Sign in to manage your garment workshop.")}
      footer={<>{t("New to GarmentBiz?")} <Link to="/register">{t("Create an account")}</Link></>}
    >
      <LanguageSelector />
      <form className="auth-form" onSubmit={handleSubmit} noValidate>
        {submissionError && <div className="auth-form-error" role="alert">{t(submissionError)}</div>}
        {verificationRequired && <div className="auth-registration-confirmation">
          <p>{t("Your email address must be verified before you can sign in.")}</p>
          <button className="auth-submit-button" type="button" onClick={() => void handleResendVerification()} disabled={resendPending}>
            {t(resendPending ? "Sending…" : "Resend verification email")}
          </button>
          {resendMessage && <p role="status" aria-live="polite">{t(resendMessage)}</p>}
          {resendError && <p className="auth-form-error" role="alert">{t(resendError)}</p>}
        </div>}

        <label className="auth-field" htmlFor="login-email">
          {t("Email address")}
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            autoFocus
            required
            maxLength={254}
            value={email}
            aria-invalid={Boolean(emailError)}
            aria-describedby={emailError ? "login-email-error" : undefined}
            onChange={(event) => {
              setEmail(event.target.value);
              if (emailError) setEmailError("");
              if (verificationRequired) {
                setVerificationRequired(false);
                setResendMessage("");
                setResendError("");
              }
            }}
            placeholder={t("you@example.com")}
          />
          {emailError && <span id="login-email-error" className="auth-field-error">{t(emailError)}</span>}
        </label>

        <label className="auth-field" htmlFor="login-password">
          {t("Password")}
          <span className="auth-password-control">
            <input
              id="login-password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              minLength={12}
              maxLength={128}
              value={password}
              aria-invalid={Boolean(passwordError)}
              aria-describedby={passwordError ? "login-password-error" : undefined}
              onChange={(event) => {
                setPassword(event.target.value);
                if (passwordError) setPasswordError("");
              }}
              placeholder={t("Enter your password")}
            />
            <button
              className="auth-password-toggle"
              type="button"
              aria-label={t(showPassword ? "Hide password" : "Show password")}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((visible) => !visible)}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </span>
          {passwordError && <span id="login-password-error" className="auth-field-error">{t(passwordError)}</span>}
        </label>

        <button className="auth-submit-button" type="submit" disabled={isSubmitting}>
          {t(isSubmitting ? "Signing in…" : "Sign in")}
        </button>
      </form>
    </AuthPageLayout>
  );
}
