/** Same rules as POST /admin/portal-users; null when the form can be sent. */
export function portalLoginProblem(f: { party_id: string; name: string; email: string; mobile: string; password: string }): string | null {
  if (!f.party_id) return 'Choose the customer or vendor.';
  if (f.name.trim().length < 2) return 'Enter the person’s name.';
  if (!f.email.trim() && !f.mobile.trim()) return 'Give an email or a mobile number to sign in with.';
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return 'The email address does not look right.';
  if (f.mobile.trim() && !/^\d{10}$/.test(f.mobile.trim())) return 'Mobile number must be 10 digits.';
  if (f.password && f.password.length < 12) return 'Password must be at least 12 characters.';
  if (!f.password && !f.mobile.trim()) return 'Without a mobile number for OTP, set a password.';
  return null;
}
