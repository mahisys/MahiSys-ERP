/**
 * Amount in words, Indian numbering (crore, lakh, thousand), as printed on tax invoices:
 * "Rupees One Lakh Eighty-Five Thousand Twenty-Four and Fifty Paise Only".
 */
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n];
  const t = TENS[Math.floor(n / 10)];
  return n % 10 ? `${t}-${ONES[n % 10]}` : t;
}

function belowThousand(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? belowHundred(r) : ''].filter(Boolean).join(' ');
}

/** Whole number in Indian words (supports beyond 99 crore by repeating "Crore"). */
export function numberInIndianWords(n: bigint): string {
  if (n < 0n) return `Minus ${numberInIndianWords(-n)}`;
  if (n === 0n) return 'Zero';
  const parts: string[] = [];
  const crore = n / 10000000n;
  let rest = Number(n % 10000000n);
  if (crore > 0n) parts.push(`${numberInIndianWords(crore)} Crore`);
  const lakh = Math.floor(rest / 100000);
  rest %= 100000;
  const thousand = Math.floor(rest / 1000);
  rest %= 1000;
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rest) parts.push(belowThousand(rest));
  return parts.join(' ');
}

export function amountInWords(paise: bigint): string {
  const neg = paise < 0n;
  const a = neg ? -paise : paise;
  const rupees = a / 100n;
  const p = Number(a % 100n);
  const words = `Rupees ${numberInIndianWords(rupees)}${p ? ` and ${belowHundred(p)} Paise` : ''} Only`;
  return neg ? `Minus ${words}` : words;
}
