// Typed wrapper around the localhost label-editor API.
// Server only does file CRUD now; rendering and export happen in the browser.

import type {
  ApiError, LabelConfig, LabelListItem, MtimeResponse,
} from "./types.ts";

export class HttpError extends Error {
  constructor(public status: number, public payload: ApiError | null) {
    super(payload?.error ?? `HTTP ${status}`);
  }
}

async function jsonOrThrow<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let payload: ApiError | null = null;
    try { payload = (await r.json()) as ApiError; } catch { /* ignore */ }
    throw new HttpError(r.status, payload);
  }
  return (await r.json()) as T;
}

export const api = {
  list(): Promise<LabelListItem[]> {
    return fetch("/api/labels").then((r) => jsonOrThrow<LabelListItem[]>(r));
  },

  get(name: string): Promise<LabelConfig> {
    return fetch(`/api/labels/${encodeURIComponent(name)}`)
      .then((r) => jsonOrThrow<LabelConfig>(r));
  },

  getRaw(name: string): Promise<string> {
    return fetch(`/api/labels/${encodeURIComponent(name)}`).then(async (r) => {
      if (!r.ok) throw new HttpError(r.status, null);
      return r.text();
    });
  },

  mtime(name: string): Promise<number> {
    return fetch(`/api/labels/${encodeURIComponent(name)}/mtime`)
      .then((r) => jsonOrThrow<MtimeResponse>(r))
      .then((j) => j.mtime);
  },

  async put(name: string, cfg: LabelConfig): Promise<void> {
    const r = await fetch(`/api/labels/${encodeURIComponent(name)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cfg),
    });
    if (!r.ok) {
      let payload: ApiError | null = null;
      try { payload = (await r.json()) as ApiError; } catch { /* ignore */ }
      throw new HttpError(r.status, payload);
    }
  },

  async delete(name: string): Promise<void> {
    const r = await fetch(`/api/labels/${encodeURIComponent(name)}`, {
      method: "DELETE",
    });
    if (!r.ok) throw new HttpError(r.status, null);
  },
};
