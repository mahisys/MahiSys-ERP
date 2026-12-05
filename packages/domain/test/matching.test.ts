import { describe, expect, it } from 'vitest';
import { comparePoToQuote, threeWayMatch, type QuoteOrPoLine } from '../src';

const quote: QuoteOrPoLine[] = [
  { itemCode: 'BRK-01', qty: 500, ratePaise: 21180n, taxPercent: 18, deliveryDate: '2026-12-20', paymentTerms: '30 days' },
  { itemCode: 'BRK-02', qty: 100, ratePaise: 5000n, taxPercent: 18, deliveryDate: '2026-12-20' },
];

describe('comparePoToQuote', () => {
  it('finds no mismatch when identical', () => {
    expect(comparePoToQuote(quote, quote)).toEqual([]);
  });
  it('reports rate, qty, tax, delivery and payment-term differences', () => {
    const po: QuoteOrPoLine[] = [
      { itemCode: 'BRK-01', qty: 550, ratePaise: 21000n, taxPercent: 12, deliveryDate: '2026-12-15', paymentTerms: '60 days' },
      quote[1],
    ];
    expect(comparePoToQuote(quote, po).map((m) => m.field)).toEqual(['rate', 'qty', 'tax', 'delivery_date', 'payment_terms']);
  });
  it('applies tolerances', () => {
    const po: QuoteOrPoLine[] = [{ ...quote[0], ratePaise: 21000n, qty: 510, deliveryDate: '2026-12-22' }, quote[1]];
    // rate −0.85%, qty +2%, delivery 2 days later
    expect(comparePoToQuote(quote, po, { ratePercent: 1, qtyPercent: 2, deliveryDays: 2 })).toEqual([]);
    expect(comparePoToQuote(quote, po, { ratePercent: 0.5, qtyPercent: 2, deliveryDays: 1 }).map((m) => m.field)).toEqual([
      'rate',
      'delivery_date',
    ]);
  });
  it('reports lines missing on either side', () => {
    const po: QuoteOrPoLine[] = [quote[0], { ...quote[1], itemCode: 'BRK-03' }];
    const r = comparePoToQuote(quote, po);
    expect(r.map((m) => [m.itemCode, m.field])).toEqual([
      ['BRK-03', 'not_in_quote'],
      ['BRK-02', 'missing_in_po'],
    ]);
  });
});

describe('threeWayMatch', () => {
  const po = [
    { lineKey: 'L1', qty: 100, ratePaise: 1000n },
    { lineKey: 'L2', qty: 50, ratePaise: 2000n },
    { lineKey: 'L3', qty: 10, ratePaise: 500n },
  ];
  const grn = [
    { lineKey: 'L1', acceptedQty: 60 },
    { lineKey: 'L1', acceptedQty: 40 },
    { lineKey: 'L2', acceptedQty: 50 },
  ];
  const tol = { qtyTolerancePercent: 2, rateTolerancePercent: 1 };

  it('matches when bill agrees with PO rate and GRN qty', () => {
    const r = threeWayMatch(po, grn, [{ lineKey: 'L1', qty: 100, ratePaise: 1000n }], tol);
    expect(r.overall).toBe('matched');
    expect(r.lines[0]).toMatchObject({ status: 'matched', grnQty: 100 });
  });
  it('detects qty, rate, missing GRN and missing PO', () => {
    const r = threeWayMatch(
      po,
      grn,
      [
        { lineKey: 'L1', qty: 103, ratePaise: 1000n }, // 3% over GRN
        { lineKey: 'L2', qty: 50, ratePaise: 2030n }, // 1.5% over PO rate
        { lineKey: 'L3', qty: 10, ratePaise: 500n }, // nothing received
        { lineKey: 'L9', qty: 1, ratePaise: 1n },
      ],
      tol,
    );
    expect(r.lines.map((l) => l.status)).toEqual(['qty_mismatch', 'rate_mismatch', 'missing_grn', 'missing_po']);
    expect(r.overall).toBe('mismatch');
  });
  it('accepts deviations within tolerance and partial bills', () => {
    const r = threeWayMatch(
      po,
      grn,
      [
        { lineKey: 'L1', qty: 102, ratePaise: 1010n },
        { lineKey: 'L2', qty: 20, ratePaise: 1990n },
      ],
      tol,
    );
    expect(r.overall).toBe('matched');
  });
  it('sums multiple bill rows on one PO line', () => {
    const r = threeWayMatch(
      po,
      grn,
      [
        { lineKey: 'L2', qty: 30, ratePaise: 2000n },
        { lineKey: 'L2', qty: 30, ratePaise: 2000n },
      ],
      tol,
    );
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ billQty: 60, status: 'qty_mismatch' });
  });
});
