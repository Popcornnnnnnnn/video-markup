export interface MarkupPoint {
  readonly x: number;
  readonly y: number;
}

export interface FreehandStroke {
  readonly id: string;
  readonly note?: string;
  readonly kind?: "box" | "freehand" | undefined;
  readonly points: ReadonlyArray<MarkupPoint>;
}

export interface CapturedVideoFrame {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
  readonly timecode: string;
}

export interface VideoMarkupMark {
  readonly id: string;
  readonly imageId: string;
  readonly time: number;
  readonly timecode: string;
  readonly strokes: ReadonlyArray<FreehandStroke>;
  readonly note: string;
  /** Number of regions already present when a whole-frame note was added. */
  readonly frameNoteIndex?: number | undefined;
  readonly baseFrame: CapturedVideoFrame;
  readonly updatedAt: number;
  readonly range?: {
    readonly end: number;
    readonly middleFrame: CapturedVideoFrame;
    readonly endFrame: CapturedVideoFrame;
  };
  readonly syncState?: "pending" | "synced" | "failed" | "local";
  readonly lastPromptLine?: string | undefined;
}

export interface ContentRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PromptLineSyncUpdate {
  readonly prevLine: string | null;
  readonly prevPrefix: string | null;
  readonly nextLine: string | null;
  readonly mediaName: string;
}

export interface DraftSyncAdapter {
  /** Return false or reject to signal a failed attachment. Async adapters are awaited. */
  readonly onUpsertImage: (imageId: string, file: File, mark: VideoMarkupMark) => unknown;
  /** Called when a mark is undone to empty or deleted. */
  readonly onRemoveImage: (imageId: string) => void;
  /** Preferred per-line anchor sync that preserves manual edits to other lines. */
  readonly onSyncPromptLine?: ((update: PromptLineSyncUpdate) => void) | undefined;
  /** Legacy whole-block prompt sync (kept for backward compatibility). */
  readonly onSyncPromptBlock?: ((nextBlock: string, prevBlock: string) => void) | undefined;
}
