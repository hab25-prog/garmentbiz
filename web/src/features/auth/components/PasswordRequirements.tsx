import { Check } from "lucide-react";
import { useLanguage } from "../../../app/providers/LanguageProvider";
import { getPasswordRequirementStatus } from "../utils/password-requirements";
import "./password-requirements.css";

export default function PasswordRequirements({ password, id = "password-requirements" }: { password: string; id?: string }) {
  const { t } = useLanguage();
  const requirements = getPasswordRequirementStatus(password);

  return (
    <ul id={id} className="password-requirements" aria-label={t("Password requirements")}>
      {requirements.map((requirement) => (
        <li
          key={requirement.id}
          className={requirement.satisfied ? "password-requirement password-requirement--met" : "password-requirement"}
          aria-label={`${t(requirement.label)}: ${t(requirement.satisfied ? "Met" : "Not met")}`}
        >
          <span className="password-requirement__check" aria-hidden="true">
            {requirement.satisfied ? <Check size={14} strokeWidth={3} /> : null}
          </span>
          <span>{t(requirement.label)}</span>
        </li>
      ))}
    </ul>
  );
}
