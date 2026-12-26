import type { VideoMarkupStore } from "./store.js";
import type { VideoMarkupMark } from "./types.js";

// Opt-in, scoped to an explicit draft key. Never persist a media URL or credentials.
export function bindPersistence(
  store: VideoMarkupStore,
  key: string,
  input: Omit<Parameters<VideoMarkupStore["restore"]>[0], "marks">,
  onError: () => void,
  onReady: () => void,
) {
  let disposed = false;
  // A reload can abort outstanding IndexedDB writes. Invalidate the old draft
  // synchronously before clearing it, so a completed send cannot be resurrected.
  const cleared = "video-markup-cleared:" + key;
  let db: IDBDatabase | undefined;
  let unsubscribe: (() => void) | undefined;
  function fail() {
    onReady();
    if (!disposed) onError();
  }
  try {
    const open = indexedDB.open("video-markup-drafts", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("marks");
    open.onerror = fail;
    open.onblocked = () => { fail(); disposed = true; };
    open.onsuccess = () => {
      db = open.result;
      if (disposed) return db.close();
      db.onversionchange = () => db?.close();
      const request = db.transaction("marks").objectStore("marks").get(key);
      request.onerror = fail;
      request.onsuccess = () => {
        if (disposed) return;
        let saved: readonly VideoMarkupMark[] | undefined = request.result;
        let discarded = false;
        try { discarded = sessionStorage.getItem(cleared) !== null; } catch { fail(); }
        if (!discarded && saved?.length && !store.getMarks(input.videoKey).length) {
          try {
            if (!saved.every(mark => mark.baseFrame.dataUrl.startsWith("data:image/png;") &&
                (!mark.range || [mark.range.middleFrame, mark.range.endFrame].every(frame => frame.dataUrl.startsWith("data:image/png;"))))) {
              throw new Error("Invalid saved frame");
            }
            store.restore({ ...input, marks: saved });
          } catch {
            fail();
            return;
          }
        }
        const save = () => {
          const marks = store.getMarks(input.videoKey);
          if (!db || saved === marks || (!saved?.length && !marks.length)) return;
          saved = marks;
          try {
            const tx = db.transaction("marks", "readwrite");
            tx.onabort = fail;
            const records = tx.objectStore("marks");
            if (marks.length) {
              records.put(marks, key);
              tx.oncomplete = () => {
                try {
                  if (saved?.length) sessionStorage.removeItem(cleared);
                } catch { fail(); }
              };
            } else {
              records.delete(key);
              sessionStorage.setItem(cleared, "1");
            }
          } catch {
            fail();
          }
        };
        unsubscribe = store.subscribe(save);
        onReady();
        save();
      };
    };
  } catch {
    fail();
  }
  return () => {
    disposed = true;
    onReady();
    unsubscribe?.();
    db?.close();
  };
}
