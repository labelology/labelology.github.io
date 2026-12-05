import { PDFDocument, degrees } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorkerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

/** Text present on every genuine shipping-label page (used to tell label pages apart from invoice-only pages). */
const LABEL_MARKER = "customeraddress";
/** Text that marks the start of the invoice section when it's combined on the same page as the label. */
const INVOICE_MARKER = "taxinvoice";
/** Common Indian courier partners used on Meesho labels, checked first since matching the exact
 * name is far more reliable than guessing which nearby text item is the carrier. */
const KNOWN_CARRIERS = [
  "Valmo",
  "Shadowfax",
  "Xpress Bees",
  "XpressBees",
  "Delhivery",
  "Ekart",
  "DTDC",
  "Bluedart",
  "Blue Dart",
  "Ecom Express",
  "Amazon Shipping",
  "India Post",
  "Shree Maruti",
  "Wow Express",
];
/** Small margin kept above the detected anchor so its border line isn't clipped. */
const TOP_PADDING_PT = 2;
/** Pages taller than this are assumed to be a combined label+invoice template (vs. an already-cropped label). */
const LIKELY_COMBINED_PAGE_HEIGHT_PT = 500;

export interface PageCropResult {
  /** Whether this page actually contains a shipping label (false = invoice-only/continuation page to skip). */
  include: boolean;
  /** Bottom y-coordinate (PDF space, origin bottom-left) of the kept region. */
  cropBottom: number;
  pageWidth: number;
  pageHeight: number;
  autoDetected: boolean;
  sku: string | null;
  carrier: string | null;
  orderNo: string | null;
  /** True if this page's text is already rotated ~90° (e.g. re-uploading our own previous output). */
  alreadyRotated: boolean;
}

interface TextItemLike {
  str: string;
  transform: number[];
  height: number;
}

/** Lowercases and strips all whitespace, so text split across adjacent PDF text runs still matches. */
function squash(text: string): string {
  return text.toLowerCase().replace(/\s+/g, "");
}

/**
 * Finds `needle` inside the squashed (whitespace-stripped) text of `items`, without relying on
 * every occurrence living in a single item or row — this survives a heading being split across
 * an arbitrary number of text runs by the PDF generator.
 */
function findSquashedPhrase(items: TextItemLike[], needle: string): TextItemLike[] | null {
  let haystack = "";
  const itemOfChar: number[] = [];
  items.forEach((item, idx) => {
    const piece = squash(item.str);
    for (let k = 0; k < piece.length; k++) itemOfChar.push(idx);
    haystack += piece;
  });

  const matchIndex = haystack.indexOf(needle);
  if (matchIndex === -1) return null;

  const startItem = itemOfChar[matchIndex];
  const endItem = itemOfChar[matchIndex + needle.length - 1];
  return items.slice(startItem, endItem + 1);
}

/**
 * Finds the nearest other text item to an anchor word (e.g. the SKU value next to "SKU", or the
 * carrier name next to "Pickup"), using straight-line distance rather than "below"/"above" +
 * same-column rules. Distance is preserved under rotation, so this works the same whether the
 * page is normal or already rotated ~90° by this app (unlike direction-based heuristics, which
 * assume un-rotated geometry and silently return wrong values once a page has been rotated).
 */
function findNearestValue(
  items: TextItemLike[],
  anchorText: string,
  options: { excludeContaining?: string[]; maxDistance?: number } = {},
): string | null {
  const { excludeContaining = [], maxDistance = 200 } = options;
  const anchor = items.find((item) => squash(item.str) === anchorText);
  if (!anchor) return null;
  const anchorX = anchor.transform[4];
  const anchorY = anchor.transform[5];

  let best: TextItemLike | null = null;
  let bestDist = Infinity;
  for (const item of items) {
    if (item === anchor) continue;
    const text = item.str.trim();
    if (!text) continue;
    const squashedText = squash(text);
    if (excludeContaining.some((bad) => squashedText.includes(bad))) continue;
    const dx = item.transform[4] - anchorX;
    const dy = item.transform[5] - anchorY;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > maxDistance) continue;
    if (dist < bestDist) {
      bestDist = dist;
      best = item;
    }
  }
  return best ? best.str.trim() : null;
}

/** Checks whether this page's text is already rotated ~90° (sideways), which is the signature
 * our own 90°-clockwise output leaves behind — used to avoid rotating an already-processed
 * label a second time if it gets re-uploaded. */
function isAlreadyRotated(items: TextItemLike[]): boolean {
  if (items.length === 0) return false;
  const sample = items.slice(0, Math.min(8, items.length));
  const rotatedCount = sample.filter(
    (item) => Math.abs(item.transform[1]) > Math.abs(item.transform[0]),
  ).length;
  return rotatedCount > sample.length / 2;
}

/**
 * Looks for an exact match against a list of known courier names anywhere on the page. Far more
 * reliable than guessing from position, since the carrier name and nearby labels ("Destination
 * Code", "Pickup", etc.) can sit at very similar distances from each other.
 */
function findKnownCarrier(items: TextItemLike[]): string | null {
  for (const item of items) {
    const text = item.str.trim();
    if (!text) continue;
    const squashedText = squash(text);
    if (KNOWN_CARRIERS.some((name) => squash(name) === squashedText)) return text;
  }
  return null;
}

async function detectPageCrop(
  pdfJsDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
): Promise<PageCropResult> {
  const page = await pdfJsDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const { width: pageWidth, height: pageHeight } = viewport;

  const textContent = await page.getTextContent();
  const items = (textContent.items as TextItemLike[]).filter((item) => item.str.trim());

  const hasLabelMarker = squash(items.map((item) => item.str).join(" ")).includes(LABEL_MARKER);

  if (!hasLabelMarker) {
    // No shipping-label content on this page at all (e.g. an invoice-only or
    // continuation page) — don't invent a label out of it.
    return {
      include: false,
      cropBottom: 0,
      pageWidth,
      pageHeight,
      autoDetected: false,
      sku: null,
      carrier: null,
      orderNo: null,
      alreadyRotated: false,
    };
  }

  const alreadyRotated = isAlreadyRotated(items);
  const sku = findNearestValue(items, "sku", {
    excludeContaining: ["size", "qty", "color", "orderno.", "productdetails"],
  });
  const carrier =
    findKnownCarrier(items) ??
    findNearestValue(items, "pickup", {
      excludeContaining: [
        "prepaid",
        "checkthepayable",
        "donotcollectcash",
        "destinationcode",
        "returncode",
      ],
    });
  const orderNo = findNearestValue(items, "orderno.", {
    excludeContaining: ["sku", "size", "qty", "color", "productdetails"],
  });

  const anchorItems = findSquashedPhrase(items, INVOICE_MARKER);

  if (anchorItems) {
    const anchorTopY = Math.max(
      ...anchorItems.map((item) => item.transform[5] + (item.height || 10)),
    );
    return {
      include: true,
      cropBottom: Math.max(0, anchorTopY - TOP_PADDING_PT),
      pageWidth,
      pageHeight,
      autoDetected: true,
      sku,
      carrier,
      orderNo,
      alreadyRotated,
    };
  }

  // Label content but no invoice marker found. If the page is already label-sized
  // this is expected (nothing to crop). If it's a full page, the marker likely
  // just wasn't recognised — keep the whole page (never cut content we're not
  // sure about) and flag it for the user to double-check.
  return {
    include: true,
    cropBottom: 0,
    pageWidth,
    pageHeight,
    autoDetected: alreadyRotated || pageHeight <= LIKELY_COMBINED_PAGE_HEIGHT_PT,
    sku,
    carrier,
    orderNo,
    alreadyRotated,
  };
}

export type SortBy = "none" | "sku" | "carrier";

export interface ProcessOptions {
  /** Order to arrange labels in the merged output. Defaults to upload order. */
  sortBy?: SortBy;
}

export interface ProcessResult {
  pdfBytes: Uint8Array;
  totalPages: number;
  autoDetectedPages: number;
  fallbackPages: number;
  skippedPages: number;
  duplicatePages: number;
}

interface LabelCandidate {
  srcPage: ReturnType<PDFDocument["getPage"]>;
  width: number;
  height: number;
  cropBottom: number;
  cropHeight: number;
  autoDetected: boolean;
  sku: string | null;
  carrier: string | null;
  orderNo: string | null;
  alreadyRotated: boolean;
}

/** Sorts unknown/missing values to the end, otherwise compares case-insensitively. */
function compareSortKey(a: string | null, b: string | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

export async function processLabelFiles(
  files: File[],
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  const sortBy = options.sortBy ?? "none";
  const outputDoc = await PDFDocument.create();

  let skippedPages = 0;
  const candidates: LabelCandidate[] = [];

  // Pass 1: detect every page's crop line without drawing anything yet, so we can
  // first find the tallest label in the whole batch (see pass 2).
  for (const file of files) {
    const arrayBuffer = await file.arrayBuffer();

    const srcDoc = await PDFDocument.load(arrayBuffer.slice(0));
    const pdfJsDoc = await pdfjsLib.getDocument({ data: arrayBuffer.slice(0) }).promise;

    const pageCount = srcDoc.getPageCount();

    for (let i = 0; i < pageCount; i++) {
      const srcPage = srcDoc.getPage(i);
      const { width, height } = srcPage.getSize();

      const detection = await detectPageCrop(pdfJsDoc, i + 1);
      if (!detection.include) {
        skippedPages++;
        continue;
      }

      const cropBottom = Math.min(Math.max(detection.cropBottom, 0), height - 10);

      candidates.push({
        srcPage,
        width,
        height,
        cropBottom,
        cropHeight: height - cropBottom,
        autoDetected: detection.autoDetected,
        sku: detection.sku,
        carrier: detection.carrier,
        orderNo: detection.orderNo,
        alreadyRotated: detection.alreadyRotated,
      });
    }

    await pdfJsDoc.destroy();
  }

  // The same order can show up more than once across an uploaded batch (e.g. the
  // seller downloads both a "labels only" export and a "labels + invoice" export
  // for the same day) — only keep the first copy of each distinct order number so
  // the same customer's label isn't printed twice. Labels where the order number
  // couldn't be read are always kept, to avoid accidentally dropping real labels.
  let duplicatePages = 0;
  const seenOrderNos = new Set<string>();
  const dedupedCandidates = candidates.filter((c) => {
    if (c.orderNo === null) return true;
    const key = squash(c.orderNo);
    if (seenOrderNos.has(key)) {
      duplicatePages++;
      return false;
    }
    seenOrderNos.add(key);
    return true;
  });

  if (sortBy !== "none") {
    dedupedCandidates.sort((a, b) => compareSortKey(a[sortBy], b[sortBy]));
  }

  // Pass 2: real labels can be a few points taller/shorter than each other (e.g. a
  // longer destination code wrapping to an extra line), which otherwise shows up as
  // slightly different widths once rotated. Normalize every label to the tallest one
  // in the batch by padding shorter labels with blank space instead of stretching them,
  // so every page in the merged PDF prints at the same physical size. Already-rotated
  // pages (re-uploaded previous output) are excluded from this and passed through as-is.
  const targetHeight = dedupedCandidates
    .filter((c) => !c.alreadyRotated)
    .reduce((max, c) => Math.max(max, c.cropHeight), 0);

  let autoDetectedPages = 0;
  let fallbackPages = 0;

  for (const candidate of dedupedCandidates) {
    const { srcPage, width, height, cropBottom, cropHeight, autoDetected, alreadyRotated } = candidate;

    if (autoDetected) autoDetectedPages++;
    else fallbackPages++;

    if (alreadyRotated) {
      // Already processed by this app (or equivalent) — copy through unchanged instead
      // of rotating a second time, which would otherwise flip it the wrong way.
      const embeddedPage = await outputDoc.embedPage(srcPage, {
        left: 0,
        bottom: 0,
        right: width,
        top: height,
      });
      const newPage = outputDoc.addPage([width, height]);
      newPage.drawPage(embeddedPage, { x: 0, y: 0, width, height });
      continue;
    }

    const embeddedPage = await outputDoc.embedPage(srcPage, {
      left: 0,
      bottom: cropBottom,
      right: width,
      top: cropBottom + cropHeight,
    });

    // 90° clockwise swaps width/height; pad to targetHeight so every output page is
    // the same size regardless of this label's natural (pre-rotation) height.
    const newPage = outputDoc.addPage([targetHeight, width]);
    newPage.drawPage(embeddedPage, {
      x: targetHeight - cropHeight,
      y: width,
      width,
      height: cropHeight,
      rotate: degrees(270), // 270° CCW === 90° clockwise
    });
  }

  const pdfBytes = await outputDoc.save();
  return {
    pdfBytes,
    totalPages: dedupedCandidates.length,
    autoDetectedPages,
    fallbackPages,
    skippedPages,
    duplicatePages,
  };
}

