/** Drawing revision helpers for the engineering item page. */

/** The mime type the file store accepts for a drawing, from the file name; null if not allowed. */
export function drawingMime(name: string): string | null {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'png') return 'image/png';
  if (ext === 'dxf') return 'application/dxf';
  return null;
}

/** Next revision letter after the highest one on file: A → B, Z → AA; numeric revisions count up. */
export function nextRevision(existing: string[]): string {
  if (!existing.length) return 'A';
  const nums = existing.filter((r) => /^\d+$/.test(r)).map(Number);
  if (nums.length === existing.length) return String(Math.max(...nums) + 1);
  const letters = existing.map((r) => r.toUpperCase()).filter((r) => /^[A-Z]+$/.test(r));
  if (!letters.length) return 'A';
  const max = letters.sort((a, b) => a.length - b.length || a.localeCompare(b)).pop()!;
  const chars = max.split('');
  let i = chars.length - 1;
  while (i >= 0 && chars[i] === 'Z') chars[i--] = 'A';
  if (i < 0) chars.unshift('A');
  else chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
  return chars.join('');
}
