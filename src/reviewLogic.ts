import type {
  FinishReviewResult,
  GradingResult,
  ReviewMessage,
  ReviewMode,
  ReviewNote,
  ReviewOpening,
  ReviewRating,
  ReviewScore,
  ReviewTask,
  ReviewTreeNode,
} from "./types";

export const VALID_SCORES: ReviewScore[] = ["correct", "partially_correct", "incorrect"];

export const VALID_REVIEW_MODES: ReviewMode[] = [
  "context_recall",
  "idea_reconstruction",
  "relationship_recall",
  "reproduction",
  "quick_check",
];

export function topLevelFolder(path: string): string {
  const cleanPath = path.replace(/\\/g, "/");
  const index = cleanPath.indexOf("/");
  return index === -1 ? "Root" : cleanPath.slice(0, index);
}

export function isExcludedPath(path: string): boolean {
  return false;
}

export function calculateNextReview(score: ReviewScore, now = Date.now()): number {
  if (score === "correct") return now + 20_000;
  if (score === "partially_correct") return now + 10_000;
  return now + 5_000;
}

export function calculateNextReviewFromRating(
  rating: ReviewRating,
  now = Date.now(),
  intervals: { hardIntervalMinutes: number; easyIntervalMinutes: number },
): number {
  const minutes = rating === "easy" ? intervals.easyIntervalMinutes : intervals.hardIntervalMinutes;
  return now + Math.max(1, minutes) * 60_000;
}

export function scoreFromRating(rating: ReviewRating): ReviewScore {
  return rating === "easy" ? "correct" : "partially_correct";
}

export function labelForRating(rating: ReviewRating): string {
  return rating === "easy" ? "Easy" : "Hard";
}

export function getPriority(note: ReviewNote): number {
  if (note.lastScore === "incorrect") return 3;
  if (note.lastScore === "partially_correct") return 2;
  if (note.lastScore === "correct") return 1;
  return 0;
}

export function getDueNotes(notes: ReviewNote[], now = Date.now()): ReviewNote[] {
  return notes
    .filter((note) => note.reviewEnabled !== false && note.nextReviewAt <= now)
    .sort((a, b) => {
      const priorityDiff = getPriority(b) - getPriority(a);
      if (priorityDiff !== 0) return priorityDiff;
      const timeDiff = a.nextReviewAt - b.nextReviewAt;
      if (timeDiff !== 0) return timeDiff;
      return a.reviewCount - b.reviewCount;
    });
}

export function buildReviewTree(notes: ReviewNote[], now = Date.now(), includeDisabled = false): ReviewTreeNode[] {
  const roots: ReviewTreeNode[] = [];
  const folders = new Map<string, Extract<ReviewTreeNode, { type: "folder" }>>();

  function ensureFolder(parts: string[]): Extract<ReviewTreeNode, { type: "folder" }> | null {
    let children = roots;
    let current: Extract<ReviewTreeNode, { type: "folder" }> | null = null;

    for (let index = 0; index < parts.length; index += 1) {
      const path = parts.slice(0, index + 1).join("/");
      const existing = folders.get(path);
      if (existing) {
        current = existing;
        children = existing.children;
        continue;
      }

      const folder: Extract<ReviewTreeNode, { type: "folder" }> = {
        type: "folder",
        name: parts[index],
        path,
        dueCount: 0,
        children: [],
      };
      folders.set(path, folder);
      children.push(folder);
      current = folder;
      children = folder.children;
    }

    return current;
  }

  for (const note of notes) {
    const cleanPath = note.path.replace(/\\/g, "/");
    if (note.reviewEnabled === false && !includeDisabled) continue;

    const parts = cleanPath.split("/").filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) continue;

    const isDue = note.reviewEnabled !== false && note.nextReviewAt <= now;
    const folder = ensureFolder(parts);
    const target = folder?.children ?? roots;
    target.push({
      type: "note",
      name: note.title || fileName.replace(/\.md$/i, ""),
      path: cleanPath,
      dueCount: isDue ? 1 : 0,
      note: { ...note, path: cleanPath },
    });
  }

  function finalize(nodes: ReviewTreeNode[]): number {
    let dueCount = 0;

    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      const dueDiff = b.dueCount - a.dueCount;
      if (dueDiff !== 0) return dueDiff;
      return a.name.localeCompare(b.name);
    });

    for (const node of nodes) {
      if (node.type === "folder") node.dueCount = finalize(node.children);
      dueCount += node.dueCount;
    }

    return dueCount;
  }

  finalize(roots);
  return roots;
}

export function inferReviewModeFromText(content: string, fallback: ReviewMode): ReviewMode {
  const normalized = content.trim().toLowerCase();
  const includesAny = (tokens: string[]) => tokens.some((token) => normalized.includes(token));

  if (includesAny(["1", "context", "problem", "\u80cc\u666f", "\u4e0a\u4e0b\u6587", "\u95ee\u9898"])) {
    return "context_recall";
  }
  if (includesAny(["2", "idea", "core", "\u601d\u8def", "\u6838\u5fc3", "\u91cd\u5efa"])) {
    return "idea_reconstruction";
  }
  if (includesAny(["3", "relationship", "link", "\u5173\u7cfb", "\u8054\u7cfb", "\u94fe\u63a5"])) {
    return "relationship_recall";
  }
  if (includesAny(["4", "reproduce", "process", "code", "\u590d\u73b0", "\u6b65\u9aa4", "\u4ee3\u7801", "\u65b9\u6cd5"])) {
    return "reproduction";
  }
  if (includesAny(["5", "quick", "check", "\u5feb\u901f", "\u68c0\u67e5"])) {
    return "quick_check";
  }

  return fallback;
}

export function createReviewMessage(role: ReviewMessage["role"], content: string, now = Date.now()): ReviewMessage {
  return { role, content, createdAt: now };
}

export function stripJsonFence(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith("```json")) return trimmed.slice(7).replace(/```\s*$/, "").trim();
  if (trimmed.startsWith("```")) return trimmed.slice(3).replace(/```\s*$/, "").trim();
  return trimmed;
}

export function parseJsonObject(content: string): unknown {
  return JSON.parse(stripJsonFence(content));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function validateReviewOpening(value: unknown): ReviewOpening {
  if (!isRecord(value)) throw new Error("ReviewOpening must be an object");
  if (typeof value.noteSummary !== "string" || value.noteSummary.trim() === "") {
    throw new Error("ReviewOpening.noteSummary is required");
  }
  if (!isStringArray(value.coreSkeleton) || value.coreSkeleton.length < 3 || value.coreSkeleton.length > 7) {
    throw new Error("ReviewOpening.coreSkeleton must contain 3 to 7 strings");
  }
  if (typeof value.firstPrinciple !== "string" || value.firstPrinciple.trim() === "") {
    throw new Error("ReviewOpening.firstPrinciple is required");
  }
  if (typeof value.suggestedApproach !== "string" || value.suggestedApproach.trim() === "") {
    throw new Error("ReviewOpening.suggestedApproach is required");
  }
  if (typeof value.openingMessage !== "string" || value.openingMessage.trim() === "") {
    throw new Error("ReviewOpening.openingMessage is required");
  }

  return {
    noteSummary: value.noteSummary,
    coreSkeleton: value.coreSkeleton,
    firstPrinciple: value.firstPrinciple,
    suggestedApproach: value.suggestedApproach,
    openingMessage: value.openingMessage,
  };
}

export function validateReviewTask(value: unknown): ReviewTask {
  if (!isRecord(value)) throw new Error("ReviewTask must be an object");
  if (!VALID_REVIEW_MODES.includes(value.mode as ReviewMode)) throw new Error("ReviewTask.mode is invalid");
  if (typeof value.instruction !== "string" || value.instruction.trim() === "") {
    throw new Error("ReviewTask.instruction is required");
  }
  if (value.hint !== undefined && typeof value.hint !== "string") throw new Error("ReviewTask.hint must be a string");
  if (value.recommendationReason !== undefined && typeof value.recommendationReason !== "string") {
    throw new Error("ReviewTask.recommendationReason must be a string");
  }
  if (!isStringArray(value.expectedFocus)) throw new Error("ReviewTask.expectedFocus must be string[]");

  return {
    mode: value.mode as ReviewMode,
    instruction: value.instruction,
    hint: value.hint,
    expectedFocus: value.expectedFocus,
    recommendationReason: value.recommendationReason,
  };
}

export function validateGradingResult(value: unknown): GradingResult {
  if (!isRecord(value)) throw new Error("GradingResult must be an object");
  if (!VALID_SCORES.includes(value.score as ReviewScore)) throw new Error("GradingResult.score is invalid");
  if (typeof value.feedback !== "string") throw new Error("GradingResult.feedback must be a string");
  if (!isStringArray(value.missingPoints)) throw new Error("GradingResult.missingPoints must be string[]");
  if (!isStringArray(value.recoveredThoughts)) throw new Error("GradingResult.recoveredThoughts must be string[]");
  if (typeof value.nextActionHint !== "string") throw new Error("GradingResult.nextActionHint must be a string");

  return {
    score: value.score as ReviewScore,
    feedback: value.feedback,
    missingPoints: value.missingPoints,
    recoveredThoughts: value.recoveredThoughts,
    nextActionHint: value.nextActionHint,
  };
}

export function validateFinishReviewResult(value: unknown): FinishReviewResult {
  const grading = validateGradingResult(value);
  if (!isRecord(value)) throw new Error("FinishReviewResult must be an object");
  if (typeof value.summary !== "string" || value.summary.trim() === "") {
    throw new Error("FinishReviewResult.summary is required");
  }
  return { ...grading, summary: value.summary };
}
