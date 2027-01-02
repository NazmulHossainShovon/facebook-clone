// Shared by the signup, account and reset-password pages. The server checks the same rule.
export const MIN_PASSWORD_LENGTH = 8;

/** The problem with a new password and its repeat, or null when both are fine. */
export function newPasswordProblem(password: string, repeat: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password !== repeat) return "The two passwords are not the same";
  return null;
}
