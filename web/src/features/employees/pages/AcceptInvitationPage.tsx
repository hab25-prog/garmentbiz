import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../../lib/api-client";
import AuthPageLayout from "../../auth/components/AuthPageLayout";
import { acceptEmployeeInvitation } from "../api/employee-invitations.api";
import { useLanguage, translateCurrent } from "../../../app/providers/LanguageProvider";
import PasswordRequirements from "../../auth/components/PasswordRequirements";
import "./accept-invitation.css";

type PageState = "form" | "submitting" | "accepted" | "missing" | "unavailable" | "uncertain";

export default function AcceptInvitationPage() {
  const { t } = useLanguage();
  const attempt = useRef(false);
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token"));
  const [password, setPassword] = useState("");
  const [pageState, setPageState] = useState<PageState>(token ? "form" : "missing");
  const [error, setError] = useState("");

  useEffect(() => {
    // The fragment is a bearer credential. Remove it from browser history before rendering further.
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (attempt.current || !token) return;
    if (password.length < 8 || password.length > 128) {
      setError("Password must be between 8 and 128 characters");
      return;
    }

    attempt.current = true;
    setError("");
    setPageState("submitting");
    try {
      const result = await acceptEmployeeInvitation({ token, password });
      setPassword("");
      if (result.data.emailNeedsVerification) {
        throw new Error("Invitation acceptance did not confirm the email address");
      }
      setPageState("accepted");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Unable to accept this invitation right now");
      if (!(cause instanceof ApiError) || cause.status === 0 || cause.status >= 500) {
        // Acceptance may have committed even though the response was lost. Never prompt an automatic retry.
        setPageState("uncertain");
      } else if ([400, 409, 410].includes(cause.status)) {
        setPageState("unavailable");
      } else {
        setPageState("form");
        attempt.current = false;
      }
    }
  }

  const accepted = pageState === "accepted";
  const submitting = pageState === "submitting";
  const title = accepted
    ? t("Invitation accepted")
    : pageState === "unavailable"
      ? t("Invitation cannot be accepted")
      : pageState === "uncertain"
        ? t("Invitation result is not confirmed")
    : pageState === "missing"
      ? t("Invitation link unavailable")
      : t("Accept employee invitation");
  const description = accepted
    ? t("Your invitation is accepted and your email is verified. You can sign in now.")
    : pageState === "unavailable"
      ? t("The invitation may be expired, revoked, already used, or no longer match the employee profile.")
      : pageState === "uncertain"
        ? t("We could not confirm the result. Try signing in. If the invitation was not accepted, reopen the original invitation email link.")
        : t("Use your GarmentBiz account password, or choose a password if you are new.");

  return (
    <AuthPageLayout
      title={title}
      description={description}
      footer={<>{t("Already have an account?")} <Link to="/login">{t("Sign in")}</Link></>}
    >
      {accepted ? (
        <div className="auth-registration-confirmation">
          <p role="status" aria-live="polite">{t("Your invitation is accepted and your email is verified. You can sign in now.")}</p>
          <Link className="auth-registration-login-link" to="/login">{t("Continue to sign in")}</Link>
        </div>
      ) : pageState === "missing" ? (
        <div className="auth-form-error" role="alert">
          <p>{t("This invitation link is missing its token. Open the full invitation link from your email.")}</p>
          <Link to="/login">{t("Return to sign in")}</Link>
        </div>
      ) : pageState === "unavailable" || pageState === "uncertain" ? (
        <div className="auth-form-error" role="alert">
          <p>{translateCurrent(t(error))}</p>
          <Link to="/login">{t("Return to sign in")}</Link>
        </div>
      ) : (
        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <p className="invitation-password-hint">
            {t("Enter the password for your account, or create one if you do not have an account yet.")}
          </p>
          {error && <div className="auth-form-error" role="alert">{translateCurrent(t(error))}</div>}
          <label className="auth-field" htmlFor="invitation-password">
            {t("Password for your GarmentBiz account")}
            <input
              id="invitation-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={128}
              value={password}
              aria-invalid={Boolean(error)}
              aria-describedby="invitation-password-requirements"
              onChange={(event) => {
                setPassword(event.target.value);
                if (error) setError("");
              }}
            />
          </label>
          <p className="invitation-password-hint">
            {t("For a new account, use a password that meets all four requirements below.")}
          </p>
          <PasswordRequirements id="invitation-password-requirements" password={password} />
          <button className="auth-submit-button" type="submit" disabled={submitting}>
            {submitting ? t("Accepting invitation…") : t("Accept invitation")}
          </button>
        </form>
      )}
    </AuthPageLayout>
  );
}
