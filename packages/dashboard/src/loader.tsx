// What a screen reads: loading, an error with Try again, or the data. A
// result older than the one shown is ignored.

import { type ReactNode, useSyncExternalStore } from "react";
import {
  ApiError,
  NetworkError,
} from "../../plexus/src/dashboard/shell/assets/api.js";

const LOADING_AFTER_MS = 150;

export class Loader<T> {
  phase: "wait" | "loading" | "ready" | "error" = "wait";
  data: T | null = null;
  error: { message: string; code?: string } | null = null;
  #read: () => Promise<{ result: T; rev: number }>;
  #rev = -1;
  #drawn = "";
  #seq = 0;
  #version = 0;
  #listeners = new Set<() => void>();

  constructor(read: () => Promise<{ result: T; rev: number }>) {
    this.#read = read;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  version = () => this.#version;
  changed() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  /** Reads again; what is on screen stays until the answer is here. */
  refetch = async () => {
    const mine = ++this.#seq;
    const timer = setTimeout(() => {
      if (mine !== this.#seq || this.phase !== "wait") return;
      this.phase = "loading";
      this.changed();
    }, LOADING_AFTER_MS);
    try {
      const { result, rev } = await this.#read();
      if (mine !== this.#seq || rev < this.#rev) return;
      this.#rev = rev;
      const now = JSON.stringify(result);
      if (this.phase === "ready" && now === this.#drawn) return;
      this.#drawn = now;
      this.data = result;
      this.error = null;
      this.phase = "ready";
      this.changed();
    } catch (err) {
      if (mine === this.#seq) this.#fail(err);
    } finally {
      clearTimeout(timer);
    }
  };

  retry = () => {
    this.phase = "wait";
    this.changed();
    void this.refetch();
  };

  #fail(err: unknown) {
    // The page says when the server cannot be reached, or signs in again.
    if (err instanceof NetworkError) return;
    if (err instanceof ApiError && err.status === 401) return;
    const code = err instanceof ApiError ? err.code : undefined;
    // What is shown, and text typed in it, is worth more than the error.
    if (this.phase === "ready" && code !== "not_found") return;
    this.phase = "error";
    this.error = {
      message: err instanceof ApiError ? err.message : String(err),
      code,
    };
    this.changed();
  }
}

/** Draws again whenever the loader changes. */
export function useLoader<T>(loader: Loader<T>): Loader<T> {
  useSyncExternalStore(loader.subscribe, loader.version);
  return loader;
}

/** The loader's state, and `children` with its data once there is some. */
export function Loaded<T>(props: {
  loader: Loader<T>;
  children: (data: T) => ReactNode;
}) {
  const { phase, data, error, retry } = useLoader(props.loader);
  if (phase === "wait") return null;
  return (
    <div data-state={phase}>
      {phase === "loading" && (
        <>
          <span className="px-sr">Loading</span>
          <div className="px-skeleton" aria-hidden="true" />
          <div className="px-skeleton" aria-hidden="true" />
          <div className="px-skeleton" aria-hidden="true" />
        </>
      )}
      {phase === "error" && error?.code === "not_found" && (
        <>
          <p>Not found</p>
          <a href="#/board">Back to the Board</a>
        </>
      )}
      {phase === "error" && error?.code !== "not_found" && (
        <>
          <p className="px-error-message">{error?.message}</p>
          {error?.code && (
            <p className="px-error-code">
              <code>{error.code}</code>
            </p>
          )}
          <button type="button" onClick={retry}>
            Try again
          </button>
        </>
      )}
      {phase === "ready" && data !== null && props.children(data)}
    </div>
  );
}
