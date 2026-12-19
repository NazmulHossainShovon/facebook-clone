// The current dub's "stop now" signal, available to every step of that dub without
// passing it around: AsyncLocalStorage keeps a value per chain of async calls.
// The worker raises it when a dub runs past its time limit; ffmpeg, Piper and web
// requests started under it are then killed or cancelled.
import { AsyncLocalStorage } from "async_hooks";

const store = new AsyncLocalStorage<AbortSignal>();

/** Runs `task` with `signal` as the current dub's stop signal */
export const runWithAbortSignal = <T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> =>
  store.run(signal, task);

/** The current dub's stop signal, if any */
export const currentAbortSignal = (): AbortSignal | undefined => store.getStore();

/** Throws if the current dub has been stopped */
export const throwIfDubAborted = (): void => store.getStore()?.throwIfAborted();

/** A request timeout that also fires when the current dub is stopped */
export const requestSignal = (timeoutMs: number): AbortSignal => {
  const timeout = AbortSignal.timeout(timeoutMs);
  const dub = currentAbortSignal();
  if (!dub) return timeout;
  // Fires when either one fires (like AbortSignal.any, which our TypeScript types don't know yet)
  const both = new AbortController();
  for (const signal of [timeout, dub]) {
    if (signal.aborted) both.abort(signal.reason);
    else signal.addEventListener("abort", () => both.abort(signal.reason), { once: true });
  }
  return both.signal;
};
