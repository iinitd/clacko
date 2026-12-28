// PlantUML rendering runs in a hidden WebView: @plantuml/core needs a browser
// and WebAssembly (Viz.js), neither of which Hermes provides. A job is queued
// here, PlantUmlRenderHost picks it up, and the SVG comes back as a promise.

export interface PlantUmlJob {
  id: string;
  source: string;
  dark: boolean;
}

interface PendingJob extends PlantUmlJob {
  resolve: (svg: string) => void;
  reject: (error: Error) => void;
}

const queue: PendingJob[] = [];
let active: PendingJob | null = null;
let sequence = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** The host subscribes so it can mount when work appears and pick the next job. */
export function subscribePlantUmlWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function renderPlantUmlWithHost(
  source: string,
  options: { dark?: boolean } = {},
  timeoutMs = 60_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    sequence += 1;
    const job: PendingJob = {
      id: `plantuml-${Date.now()}-${sequence}`,
      source,
      dark: options.dark === true,
      resolve,
      reject,
    };
    queue.push(job);
    const timer = setTimeout(() => {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index, 1);
      if (active?.id === job.id) active = null;
      reject(new Error("PlantUML preview timed out while rendering this diagram."));
      notify();
    }, timeoutMs);
    const settle = () => clearTimeout(timer);
    job.resolve = (svg) => {
      settle();
      resolve(svg);
    };
    job.reject = (error) => {
      settle();
      reject(error);
    };
    notify();
  });
}

/** The host calls this when it mounts or after finishing a job. */
export function takePlantUmlJob(): PlantUmlJob | null {
  if (active || queue.length === 0) return null;
  active = queue.shift() ?? null;
  return active ? { id: active.id, source: active.source, dark: active.dark } : null;
}

export function finishPlantUmlJob(id: string, svg: string | null, error?: string): void {
  const job = active;
  if (!job || job.id !== id) return;
  active = null;
  if (svg !== null) job.resolve(svg);
  else job.reject(new Error(error ?? "Could not render this PlantUML diagram."));
  notify();
}

/** Drops a job the host can no longer answer, e.g. when it unmounts. */
export function cancelPlantUmlJob(id: string, reason: string): void {
  const job = active;
  if (!job || job.id !== id) return;
  active = null;
  job.reject(new Error(reason));
  notify();
}

/** Rejects everything outstanding, e.g. when the host page fails to load. */
export function cancelAllPlantUmlJobs(reason: string): void {
  for (const job of queue.splice(0)) job.reject(new Error(reason));
  if (active) {
    active.reject(new Error(reason));
    active = null;
  }
  notify();
}
