export interface MarkupPoint {
  readonly x: number;
  readonly y: number;
}

export interface FreehandStroke {
  readonly id: string;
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
  readonly baseFrame: CapturedVideoFrame;
  readonly updatedAt: number;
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
  /** Called whenever a mark's rendered PNG is created or updated in place. */
  readonly onUpsertImage: (imageId: string, file: File, mark: VideoMarkupMark) => void;
  /** Called when a mark is undone to empty or deleted. */
  readonly onRemoveImage: (imageId: string) => void;
  /** Preferred per-line anchor sync that preserves manual edits to other lines. */
  readonly onSyncPromptLine?: ((update: PromptLineSyncUpdate) => void) | undefined;
  /** Legacy whole-block prompt sync (kept for backward compatibility). */
  readonly onSyncPromptBlock?: ((nextBlock: string, prevBlock: string) => void) | undefined;
}
