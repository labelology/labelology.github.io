# Labelology

A client-side web app that automates the repetitive Meesho label workflow:

1. Upload the label+invoice PDF(s) you download from Meesho (one page per order).
2. The app auto-detects the "TAX INVOICE" marker on each page and crops it away,
   keeping just the shipping label (address, barcode, product details).
3. Each cropped label is rotated 180° for printing.
4. All labels from all uploaded files are merged into a single print-ready PDF,
   so you can print every order with one print command.

Everything runs locally in the browser (pdf-lib + pdfjs-dist) — no files are
uploaded to a server.

## Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Notes

- If a page doesn't contain the "TAX INVOICE" text (e.g. it's already a
  cropped label), it's kept as-is (not cropped) and just rotated, so content
  is never destructively cut.
- Use the "Fine-tune crop line" field to nudge the crop line up/down (in PDF
  points) if a template puts the marker slightly differently.
