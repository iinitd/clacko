// PDF text extraction runs in a hidden WebView: pdf.js needs a browser, and
// the reader already ships it. A job is queued here, the host component picks
// it up, and the answer comes back as a promise the file tools can await.

export interface PdfTextJob {
  id: string;
  base64: string;
}

interface PendingJob extends PdfTextJob {
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

const queue: PendingJob[] = [];
let active: PendingJob | null = null;
let sequence = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** The host subscribes so it can mount when work appears and unmount when idle. */
export function subscribePdfTextWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function hasPdfTextWork(): boolean {
  return active !== null || queue.length > 0;
}

export function extractPdfText(base64: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    sequence += 1;
    const job: PendingJob = { id: `pdf-text-${Date.now()}-${sequence}`, base64, resolve, reject };
    queue.push(job);
    const timer = setTimeout(() => {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      if (active?.id === job.id) active = null;
      reject(new Error("Reading this PDF took too long."));
      notify();
    }, timeoutMs);
    const settle = () => clearTimeout(timer);
    job.resolve = (text) => {
      settle();
      resolve(text);
    };
    job.reject = (error) => {
      settle();
      reject(error);
    };
    notify();
  });
}

/** The host calls this when it mounts or after finishing a job. */
export function takePdfTextJob(): PdfTextJob | null {
  if (active || queue.length === 0) return null;
  active = queue.shift() ?? null;
  return active ? { id: active.id, base64: active.base64 } : null;
}

export function finishPdfTextJob(text: string | null, error?: string): void {
  const job = active;
  active = null;
  if (job) {
    if (text !== null) job.resolve(text);
    else job.reject(new Error(error ?? "Could not read this PDF."));
  }
  notify();
}

/** Rejects whatever is queued, e.g. when the host unmounts for good. */
export function cancelPdfTextJobs(reason: string): void {
  for (const job of queue.splice(0)) job.reject(new Error(reason));
  if (active) {
    active.reject(new Error(reason));
    active = null;
  }
  notify();
}
