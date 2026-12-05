import { useCallback, useMemo, useRef, useState } from "react";
import { processLabelFiles, type ProcessResult, type SortBy } from "./lib/pdfProcessor";
import { renderPdfPagesToDataUrls } from "./lib/renderPdfPreview";
import "./App.css";

interface UploadedFile {
  id: string;
  file: File;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function App() {
  const [uploads, setUploads] = useState<UploadedFile[]>([]);
  const [sortBy, setSortBy] = useState<SortBy>("none");
  const [isDragging, setIsDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [outputUrl, setOutputUrl] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const printFrameRef = useRef<HTMLIFrameElement>(null);

  const totalSize = useMemo(
    () => uploads.reduce((sum, u) => sum + u.file.size, 0),
    [uploads],
  );

  const addFiles = useCallback((fileList: FileList | File[]) => {
    const pdfFiles = Array.from(fileList).filter(
      (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"),
    );
    if (pdfFiles.length === 0) return;
    setUploads((prev) => [
      ...prev,
      ...pdfFiles.map((file) => ({
        id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2)}`,
        file,
      })),
    ]);
    setResult(null);
    setOutputUrl((prevUrl) => {
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      return null;
    });
    setPreviewUrls([]);
  }, []);

  const removeUpload = useCallback((id: string) => {
    setUploads((prev) => prev.filter((u) => u.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    setUploads([]);
    setResult(null);
    setError(null);
    setPreviewUrls([]);
    setOutputUrl((prevUrl) => {
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      return null;
    });
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
    },
    [addFiles],
  );

  const handleProcess = useCallback(async () => {
    if (uploads.length === 0) return;
    setProcessing(true);
    setError(null);
    try {
      const processed = await processLabelFiles(uploads.map((u) => u.file), { sortBy });
      setResult(processed);

      const blob = new Blob([processed.pdfBytes as BlobPart], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      setOutputUrl((prevUrl) => {
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        return url;
      });

      const previews = await renderPdfPagesToDataUrls(processed.pdfBytes, 6);
      setPreviewUrls(previews);
      // Clear the queue now that these files are baked into the result, so the next
      // upload starts a fresh batch instead of silently re-merging old labels.
      setUploads([]);
    } catch (err) {
      console.error(err);
      setError(
        err instanceof Error
          ? err.message
          : "Something went wrong while processing the PDFs.",
      );
    } finally {
      setProcessing(false);
    }
  }, [uploads, sortBy]);

  const handlePrint = useCallback(() => {
    const frame = printFrameRef.current;
    if (!frame || !outputUrl) return;
    frame.src = outputUrl;
    frame.onload = () => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    };
  }, [outputUrl]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>Labelology</h1>
        <p>Crop, rotate &amp; merge your Meesho shipping labels — ready for one-click printing.</p>
      </header>

      <main className="app-main">
        <section
          className={`dropzone ${isDragging ? "dropzone--active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              // Reset so re-selecting the same file(s) still fires a change event next time.
              e.target.value = "";
            }}
          />
          <p className="dropzone-title">Drop Meesho label+invoice PDFs here</p>
          <p className="dropzone-hint">or click to browse — multiple files supported</p>
        </section>

        {uploads.length > 0 && (
          <section className="file-list">
            <div className="file-list-header">
              <span>
                {uploads.length} file{uploads.length > 1 ? "s" : ""} · {formatBytes(totalSize)}
              </span>
              <button className="link-button" onClick={clearAll}>
                Clear all
              </button>
            </div>
            <ul>
              {uploads.map((u) => (
                <li key={u.id}>
                  <span className="file-name">{u.file.name}</span>
                  <span className="file-size">{formatBytes(u.file.size)}</span>
                  <button className="remove-button" onClick={() => removeUpload(u.id)} aria-label="Remove">
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="controls">
          <div className="sort-control">
            <span className="sort-control-label">Sort labels by</span>
            <div className="radio-group">
              {(
                [
                  { value: "none", label: "Upload order" },
                  { value: "sku", label: "SKU" },
                  { value: "carrier", label: "Delivery partner" },
                ] as const
              ).map((option) => (
                <label key={option.value} className="radio-option">
                  <input
                    type="radio"
                    name="sortBy"
                    value={option.value}
                    checked={sortBy === option.value}
                    onChange={() => setSortBy(option.value)}
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </div>
          <p className="offset-hint">
            Groups labels together in the merged PDF so same-SKU or same-courier orders print
            back-to-back. Labels where this couldn't be read are placed at the end.
          </p>
          <button
            className="primary-button"
            disabled={uploads.length === 0 || processing}
            onClick={handleProcess}
          >
            {processing ? "Processing…" : "Crop, rotate & merge labels"}
          </button>
          {error && <p className="error-text">{error}</p>}
        </section>

        {result && (
          <section className="result">
            <h2>Done</h2>
            <p>
              {result.totalPages} label{result.totalPages > 1 ? "s" : ""} processed ·{" "}
              {result.autoDetectedPages} auto-detected
              {result.fallbackPages > 0 && (
                <> · {result.fallbackPages} used a fallback crop (please verify these below)</>
              )}
              {result.skippedPages > 0 && (
                <>
                  {" "}
                  · {result.skippedPages} non-label page{result.skippedPages > 1 ? "s" : ""}{" "}
                  (e.g. invoice-only pages) skipped
                </>
              )}
              {result.duplicatePages > 0 && (
                <>
                  {" "}
                  · {result.duplicatePages} duplicate order{result.duplicatePages > 1 ? "s" : ""}{" "}
                  skipped (already included from another file)
                </>
              )}
            </p>
            <div className="result-actions">
              <a className="primary-button" href={outputUrl ?? "#"} download="labelology-print-ready.pdf">
                Download merged PDF
              </a>
              <button className="secondary-button" onClick={handlePrint}>
                Print all labels
              </button>
            </div>

            {previewUrls.length > 0 && (
              <div className="preview-grid">
                {previewUrls.map((url, i) => (
                  <img key={i} src={url} alt={`Label ${i + 1} preview`} />
                ))}
                {result.totalPages > previewUrls.length && (
                  <p className="preview-more">
                    + {result.totalPages - previewUrls.length} more page
                    {result.totalPages - previewUrls.length > 1 ? "s" : ""} in the download
                  </p>
                )}
              </div>
            )}
          </section>
        )}
      </main>

      <iframe ref={printFrameRef} title="print-frame" className="print-frame" />
    </div>
  );
}
