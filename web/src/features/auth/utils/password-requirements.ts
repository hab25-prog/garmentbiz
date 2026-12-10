export const PASSWORD_REQUIREMENTS = [
  { id: "length", label: "At least 8 characters" },
  { id: "uppercase", label: "At least one uppercase letter" },
  { id: "lowercase", label: "At least one lowercase letter" },
  { id: "number", label: "At least one number" },
] as const;

export function getPasswordRequirementStatus(password: string): Array<{
  id: (typeof PASSWORD_REQUIREMENTS)[number]["id"];
  label: (typeof PASSWORD_REQUIREMENTS)[number]["label"];
  satisfied: boolean;
}> {
  return PASSWORD_REQUIREMENTS.map((requirement) => ({
    ...requirement,
    satisfied: requirement.id === "length"
      ? password.length >= 8
      : requirement.id === "uppercase"
        ? /[A-Z]/.test(password)
        : requirement.id === "lowercase"
          ? /[a-z]/.test(password)
          : /[0-9]/.test(password),
  }));
}
