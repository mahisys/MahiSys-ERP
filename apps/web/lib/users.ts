export interface RoleRef { role_code: string; plant_id: string | null }
export interface NewUserForm { name: string; email: string; mobile: string; password: string; locale: string; roles: RoleRef[] }

/** Client-side check of the new-user form (same rules as POST /admin/users); null when it can be sent. */
export function newUserProblem(f: NewUserForm): string | null {
  if (f.name.trim().length < 2) return 'Enter the person’s name.';
  if (!f.email.trim() && !f.mobile.trim()) return 'Give an email or a mobile number to sign in with.';
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return 'The email address does not look right.';
  if (f.mobile.trim() && !/^\d{10}$/.test(f.mobile.trim())) return 'Mobile number must be 10 digits.';
  if (f.password && f.password.length < 12) return 'Password must be at least 12 characters.';
  if (!f.password && !f.mobile.trim()) return 'Without a mobile number for OTP, set a password.';
  if (!f.roles.length || f.roles.some((r) => !r.role_code)) return 'Choose a role on every row, or remove the empty row.';
  return null;
}
