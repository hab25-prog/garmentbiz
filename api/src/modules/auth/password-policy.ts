/** Password requirements for newly created GarmentBiz accounts. */
export function isValidNewAccountPassword(password: unknown): password is string {
  return typeof password === "string" && password.length >= 8 && password.length <= 128 &&
    /[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password);
}

/** Existing account credentials are checked by verification, but still respect supported length bounds. */
export function isValidPasswordLength(password: unknown): password is string {
  return typeof password === "string" && password.length >= 8 && password.length <= 128;
}
