# @mahisys/domain

Pure business logic with no I/O: functions take every input, including "now" and statutory settings, as arguments. All money is integer paise (`bigint`). Quantities are numbers rounded to 4 decimal places. Run the tests with `pnpm --filter @mahisys/domain test`.

## Modules

| Module | What it does |
| --- | --- |
| money | Paise arithmetic, half-up rounding, Indian ₹ grouping (lakh/crore), allocation |
| dates | IST `DD Mon YYYY`, financial year April–March |
| gstin | GSTIN checksum, PAN and HSN validation |
| gst | CGST/SGST vs IGST split, invoice totals with round-off |
| costSheet | Cost sheet from BOM, routing, rates, overhead and margin, with a margin-floor check |
| mrp | Regenerative MRP: low-level codes, netting, lead-time offset, lot sizing, safety stock, pegging |
| valuation | Weighted average and FIFO |
| posting | Every row of SPEC §9.2 as a balanced voucher |
| calendar | SLA due times on two-shift working calendars, reminder ladders |
| msme | MSME due date capped by the statutory limit |
| tds | TDS by section with thresholds and a no-PAN rate |
| oee | OEE |
| ewayBill | E-way bill validity and threshold |
| numberSeries | Document numbers with financial-year codes |
| einvoice | Pre-validation, NIC v1.1 payload, cancellation window |
| matching | Customer PO vs quotation; three-way match |
| scheduling | Machine double-booking check, capacity load, promised date |
| vendorRating | On-time %, PPM, score |
| quality | Readings, inspection result, repeat defects, AQL lookup |
| jobwork | Challan balance, close check, statutory return date |

## Assumptions (each marked `// ASSUMPTION:` in code)

1. **Compact ₹ format:** below ₹1 lakh it shows whole rupees with grouping.
2. **Adding years to 29 Feb:** lands on 28 Feb in a non-leap year.
3. **GSTIN layout:** only the normal-taxpayer format is accepted (14th character `Z`).
4. **HSN length:** 2, 4, 6 or 8 digits.
5. **SEZ and exports:** not auto-detected; the caller passes place of supply `96`.
6. **Invoice tax:** computed per line, then summed.
7. **Scrap %:** a mark-up on net quantity, net × (1 + s%), in both costing and MRP.
8. **Cost sheet:**
   - Components are totalled for the batch, then divided by quantity for per-unit figures.
   - Labour is charged on both setup and cycle time.
9. **MRP lot sizing:**
   - Fixed: one order in whole multiples of the lot size.
   - Min/max: when stock drops below the higher of min and safety stock, order up to max.
10. **MRP dates:** past-due demand and overdue receipts are counted as today and flagged.
11. **MRP BOMs:** a BOM on a "buy" item is ignored.
12. **Stock transfer between GSTINs:** one voucher with both the sale side and the purchase side, using inter-unit accounts.
13. **Shift crossing midnight:** belongs to the day it starts.
14. **SLA of 0 minutes:** returns the start time.
15. **Reminders:** offsets that would fall before creation are skipped.
16. **MSME:** with no agreed period, the cap is the credit period.
17. **E-way bill validity:**
    - Validity days = distance ÷ km per day, rounded up, minimum 1.
    - A bill made on day D is valid until 23:59:59.999 IST on D + N.
18. **E-invoice:** an SAC code (starting 99) must match the service flag.
19. **PO vs quotation:** an earlier delivery date than quoted is a mismatch; a later one is fine within tolerance.
20. **Three-way match quantity:** under-billing passes; only over-billing beyond tolerance fails. Rate is checked both ways.
21. **TDS:** applies if either threshold is exceeded, and always if neither is set.
22. **Vendor rating:** with no data, the vendor scores 100 on that dimension.
23. **Inspections:** one with no readings fails.
24. **Promised date:** the buffer is counted in calendar days.
25. **Job-work return deadline:** challan date + N years, inclusive.
