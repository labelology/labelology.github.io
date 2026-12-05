import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorkerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

/** Renders the first `maxPages` pages of a PDF to PNG data URLs, for preview thumbnails. */
export async function renderPdfPagesToDataUrls(
  pdfBytes: Uint8Array,
  maxPages = 4,
): Promise<string[]> {
  const doc = await pdfjsLib.getDocument({ data: pdfBytes.slice(0) }).promise;
  const pageCount = Math.min(doc.numPages, maxPages);
  const dataUrls: string[] = [];

  for (let i = 1; i <= pageCount; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 2 });

    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const context = canvas.getContext("2d");
    if (!context) continue;

    await page.render({ canvasContext: context, viewport }).promise;
    dataUrls.push(canvas.toDataURL("image/png"));
  }

  await doc.destroy();
  return dataUrls;
}
