# Quick Documents — Quotation / Invoice / Receipt (HTML → PDF)

Open `templates/quick-documents.html` in Chrome or Safari. No server, no build step.

## What it does

- Three tabs: **Quotation**, **Invoice**, **Receipt**.
- Fill company / customer / document / line-item values on the left.
- Live A4 preview on the right.
- **列印 / 儲存 PDF** opens the browser print dialog — choose **Save as PDF**.
- Data is saved in `localStorage` per mode; **重設** clears that mode.
- Content auto-scales down to fit **one A4 page** (210 × 297 mm). If it still
  does not fit at 55%, the status bar shows a warning — reduce the number of
  lines.

## Print settings

- Paper: **A4**
- Margins: **None**
- Background graphics: **On**
- Scale: **Default / 100%**

The HTML already uses `@page { size: A4; margin: 0; }` and a fixed 210 × 297 mm
sheet, so it should produce one A4 page.

## Modes

| Mode | Shows |
|---|---|
| Quotation | Quote no., issue date, valid until, line items, discount, bank details, terms |
| Invoice | Invoice no., issue date, due date, quote ref, line items, discount, bank details, terms |
| Receipt | Receipt no., payment date, method, bank reference, payment lines, amount received |

Watermarks: quotation `ACCEPTED` / `SUPERSEDED`; invoice `PAID` / `VOID`; any
mode `VOID` when status is void.

## Notes / limits

- This is a **manual / ad-hoc** document tool. For documents generated from the
  accounting database, use the CLI:
  ```text
  acc pdf quote --company TEST01 --number <quote-number>
  acc pdf invoice --company TEST01 --number INV-YYYYMMDD-XX
  acc pdf receipt --company TEST01 --id <payment-id>
  ```
- No multi-page invoices; one A4 page max.
- No logo image upload; the initials block is generated from the `Initials` field.
- No tax/VAT (Hong Kong HKD).
- No server-side storage; everything stays in the browser unless you print/save.
