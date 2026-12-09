import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiError } from "../../../lib/api-client";
import { useAuth } from "../context/AuthProvider";
import AuthPageLayout from "../components/AuthPageLayout";
import { useLanguage } from "../../../app/providers/LanguageProvider";
import { LanguageSelector } from "../../../app/components/LanguageSelector";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
type RegistrationStage = "email" | "code" | "details" | "complete";
interface RegistrationErrors { email?: string; code?: string; fullName?: string; businessName?: string; password?: string; confirmPassword?: string }

export default function RegisterPage() {
  const { register, requestRegistrationCode, verifyRegistrationCode } = useAuth();
  const { language, t } = useLanguage();
  const submitting = useRef(false);
  const [stage, setStage] = useState<RegistrationStage>("email");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [proof, setProof] = useState("");
  const [proofExpiresAt, setProofExpiresAt] = useState(0);
  const [now, setNow] = useState(0);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [businessName, setBusinessName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<RegistrationErrors>({});
  const [submissionError, setSubmissionError] = useState("");
  const registrationStage = stage === "details" && proofExpiresAt > 0 && now >= proofExpiresAt ? "code" : stage;
  const proofExpired = stage === "details" && registrationStage === "code";

  useEffect(() => {
    if (resendSeconds <= 0 && !(stage === "details" && proofExpiresAt > now)) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      setResendSeconds((value) => Math.max(0, value - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSeconds, stage, proofExpiresAt, now]);

  function validateDetails(): RegistrationErrors {
    const next: RegistrationErrors = {};
    if (!fullName.trim()) next.fullName = "Enter your full name.";
    else if (fullName.trim().length > 120) next.fullName = "Full name must be 120 characters or fewer.";
    if (!businessName.trim()) next.businessName = "Enter your business name.";
    else if (businessName.trim().length > 160) next.businessName = "Business name must be 160 characters or fewer.";
    if (password.length < 8 || password.length > 128 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
      next.password = "Use at least 8 characters with an uppercase letter, a lowercase letter, and a number.";
    }
    if (confirmPassword !== password) next.confirmPassword = "Passwords do not match.";
    return next;
  }

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalized) || normalized.length > 254) {
      setErrors({ email: "Enter a valid email address (254 characters or fewer)." });
      return;
    }
    submitting.current = true;
    setPending(true);
    setErrors({});
    setSubmissionError("");
    try {
      const response = await requestRegistrationCode(normalized);
      setEmail(normalized);
      setCode("");
      setResendSeconds(response.data.retryAfterSeconds);
      setStage("code");
    } catch (error) {
      setSubmissionError(error instanceof ApiError ? error.message : "We could not send a code right now. Please try again.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  async function resendCode() {
    if (submitting.current || resendSeconds > 0) return;
    submitting.current = true;
    setPending(true);
    setSubmissionError("");
    try {
      const response = await requestRegistrationCode(email);
      setCode("");
      setResendSeconds(response.data.retryAfterSeconds);
    } catch (error) {
      setSubmissionError(error instanceof ApiError ? error.message : "We could not send a code right now. Please try again.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  async function checkCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    if (!/^\d{6}$/.test(code)) {
      setErrors({ code: "Enter the six-digit code from your email." });
      return;
    }
    submitting.current = true;
    setPending(true);
    setErrors({});
    setSubmissionError("");
    try {
      const verified = await verifyRegistrationCode(email, code);
      setProof(verified.proof);
      setProofExpiresAt(new Date(verified.expiresAt).getTime());
      setStage("details");
    } catch (error) {
      setErrors({ code: error instanceof ApiError ? error.message : "The verification code is invalid or expired." });
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  async function completeRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const nextErrors = validateDetails();
    setErrors(nextErrors);
    setSubmissionError("");
    if (Object.keys(nextErrors).length || !proof || Date.now() >= proofExpiresAt) {
      if (!proof || Date.now() >= proofExpiresAt) {
        setProof("");
        setStage("code");
        setSubmissionError("Your verification expired. Enter a new code to continue.");
      }
      return;
    }
    submitting.current = true;
    setPending(true);
    try {
      await register({ fullName: fullName.trim(), verificationProof: proof, businessName: businessName.trim(), password, language });
      setProof("");
      setStage("complete");
    } catch (error) {
      setSubmissionError(error instanceof ApiError ? error.message : "Unable to create your account right now. Please try again.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function fieldError(field: keyof RegistrationErrors, id: string) {
    return errors[field] ? <span id={id} className="auth-field-error">{t(errors[field]!)}</span> : null;
  }

  const titles: Record<RegistrationStage, string> = {
    email: "Create your GarmentBiz account",
    code: "Enter your verification code",
    details: "Complete your account",
    complete: "Registration submitted",
  };
  const descriptions: Record<RegistrationStage, string> = {
    email: "Enter your email address to get started.",
    code: "Enter the six-digit code sent to your email. The code expires after 10 minutes.",
    details: "Your email is verified. Finish setting up your owner account and business.",
    complete: "Your request has been received. Try signing in to continue.",
  };

  return (
    <AuthPageLayout
      title={t(titles[registrationStage])}
      description={t(descriptions[registrationStage])}
      footer={<>{t("Already registered?")} <Link to="/login">{t("Sign in")}</Link></>}
    >
      <LanguageSelector />
      {registrationStage === "complete" ? (
        <div className="auth-registration-confirmation" role="status" aria-live="polite">
          <p>{t("If your registration was completed, you can now sign in. If an account already exists for this email, sign in with that account.")}</p>
          <Link className="auth-registration-login-link" to="/login">{t("Return to sign in")}</Link>
        </div>
      ) : (
        <>
          <p className="auth-registration-stage" aria-live="polite">{t("Step {current} of 3", { current: registrationStage === "email" ? 1 : registrationStage === "code" ? 2 : 3 })}</p>
          {(submissionError || (proofExpired ? "Your verification expired. Enter a new code to continue." : "")) && <div className="auth-form-error" role="alert">{t(submissionError || "Your verification expired. Enter a new code to continue.")}</div>}
          {registrationStage === "email" && (
            <form className="auth-form auth-register-form" onSubmit={requestCode} noValidate>
              <label className="auth-field" htmlFor="register-email">{t("Email address")}
                <input id="register-email" type="email" autoComplete="email" autoFocus required maxLength={254} value={email} disabled={pending} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? "register-email-error" : undefined} onChange={(event) => setEmail(event.target.value)} placeholder={t("you@example.com")} />
                {fieldError("email", "register-email-error")}
              </label>
              <button className="auth-submit-button" type="submit" disabled={pending}>{t(pending ? "Sending code…" : "Send verification code")}</button>
            </form>
          )}
          {registrationStage === "code" && (
            <form className="auth-form auth-register-form" onSubmit={checkCode} noValidate>
              <p className="auth-registration-email">{email}</p>
              <label className="auth-field" htmlFor="register-code">{t("Six-digit verification code")}
                <input id="register-code" inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={6} pattern="[0-9]{6}" value={code} disabled={pending} aria-invalid={Boolean(errors.code)} aria-describedby={errors.code ? "register-code-error" : undefined} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" />
                {fieldError("code", "register-code-error")}
              </label>
              <div className="auth-registration-actions">
                <button className="auth-secondary-button" type="button" disabled={pending} onClick={() => { setStage("email"); setErrors({}); setSubmissionError(""); }}>{t("Change email")}</button>
                <button className="auth-secondary-button" type="button" onClick={() => void resendCode()} disabled={pending || resendSeconds > 0}>{t(resendSeconds > 0 ? "Resend code in {seconds}s" : "Resend code", { seconds: resendSeconds })}</button>
              </div>
              <button className="auth-submit-button" type="submit" disabled={pending}>{t(pending ? "Checking code…" : "Verify email")}</button>
            </form>
          )}
          {registrationStage === "details" && (
            <form className="auth-form auth-register-form" onSubmit={completeRegistration} noValidate>
              <label className="auth-field" htmlFor="register-verified-email">{t("Verified email address")}
                <input id="register-verified-email" type="email" value={email} readOnly aria-readonly="true" />
              </label>
              <p className="auth-registration-note">{t("Complete registration within 15 minutes or verify your email again.")}</p>
              <label className="auth-field" htmlFor="register-full-name">{t("Full name")}
                <input id="register-full-name" autoComplete="name" autoFocus required maxLength={120} value={fullName} aria-invalid={Boolean(errors.fullName)} aria-describedby={errors.fullName ? "register-full-name-error" : undefined} onChange={(event) => setFullName(event.target.value)} placeholder={t("Your full name")} />
                {fieldError("fullName", "register-full-name-error")}
              </label>
              <label className="auth-field" htmlFor="register-business-name">{t("Business name")}
                <input id="register-business-name" autoComplete="organization" required maxLength={160} value={businessName} aria-invalid={Boolean(errors.businessName)} aria-describedby={errors.businessName ? "register-business-name-error" : undefined} onChange={(event) => setBusinessName(event.target.value)} placeholder={t("Your workshop or business")} />
                {fieldError("businessName", "register-business-name-error")}
              </label>
              <label className="auth-field" htmlFor="register-password">{t("Password")}
                <span className="auth-password-control"><input id="register-password" type={showPassword ? "text" : "password"} autoComplete="new-password" required minLength={8} maxLength={128} value={password} aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? "register-password-error" : "register-password-help"} onChange={(event) => setPassword(event.target.value)} placeholder={t("At least 8 characters")} /><button className="auth-password-toggle" type="button" aria-label={t(showPassword ? "Hide password" : "Show password")} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></span>
                <span id="register-password-help" className="auth-registration-note">{t("Use at least 8 characters with an uppercase letter, a lowercase letter, and a number.")}</span>
                {fieldError("password", "register-password-error")}
              </label>
              <label className="auth-field" htmlFor="register-confirm-password">{t("Confirm password")}
                <span className="auth-password-control"><input id="register-confirm-password" type={showConfirmation ? "text" : "password"} autoComplete="new-password" required value={confirmPassword} aria-invalid={Boolean(errors.confirmPassword)} aria-describedby={errors.confirmPassword ? "register-confirm-password-error" : undefined} onChange={(event) => setConfirmPassword(event.target.value)} placeholder={t("Enter the same password again")} /><button className="auth-password-toggle" type="button" aria-label={t(showConfirmation ? "Hide confirmation" : "Show confirmation")} aria-pressed={showConfirmation} onClick={() => setShowConfirmation((value) => !value)}>{showConfirmation ? <EyeOff size={18} /> : <Eye size={18} />}</button></span>
                {fieldError("confirmPassword", "register-confirm-password-error")}
              </label>
              <button className="auth-submit-button" type="submit" disabled={pending || !proof}>{t(pending ? "Creating account…" : "Create account")}</button>
            </form>
          )}
        </>
      )}
    </AuthPageLayout>
  );
}
