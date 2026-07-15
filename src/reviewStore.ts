import type { Plugin, TFile } from "obsidian";
import type {
  FinishReviewResult,
  FolderReviewGroup,
  PluginData,
  ReviewMessage,
  ReviewMode,
  ReviewNote,
  ReviewOpening,
  ReviewRating,
  ReviewSession,
  ReviewSettings,
  ReviewTreeNode,
} from "./types";
import {
  buildReviewTree,
  calculateNextReview,
  calculateNextReviewFromRating,
  createReviewMessage,
  getDueNotes,
  labelForRating,
  scoreFromRating,
  topLevelFolder,
} from "./reviewLogic";

export const DEFAULT_SETTINGS: ReviewSettings = {
  deepseekApiKey: "",
  model: "deepseek-chat",
  autoTrackNewNotes: true,
  scheduleMode: "normal",
  hardIntervalMinutes: 1440,
  easyIntervalMinutes: 10080,
  asrEndpoint: "",
  asrAppId: "",
  asrAccessToken: "",
  asrCluster: "",
};

const DEFAULT_DATA: PluginData = {
  settings: DEFAULT_SETTINGS,
  notes: {},
};

type LegacyReviewNote = Partial<ReviewNote> & {
  path: string;
  title?: string;
};

function makeSessionId(now = Date.now()): string {
  return `session-${now}-${Math.random().toString(36).slice(2, 8)}`;
}

function summarizeSessionTranscript(session: ReviewSession, fallback: string): string {
  const text = session.transcript
    .filter((message) => message.role === "user")
    .map((message) => message.content.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!text) return fallback;
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

function migrateNote(value: LegacyReviewNote): ReviewNote {
  const path = value.path;
  return {
    path,
    folder: value.folder ?? topLevelFolder(path),
    title: value.title ?? path.replace(/\.md$/i, ""),
    reviewEnabled: value.reviewEnabled ?? true,
    createdAt: value.createdAt ?? Date.now(),
    lastReviewedAt: value.lastReviewedAt,
    nextReviewAt: value.nextReviewAt ?? Date.now(),
    reviewCount: value.reviewCount ?? 0,
    lastScore: value.lastScore,
    lastFeedback: value.lastFeedback,
    lastReviewMode: value.lastReviewMode,
    memorySummary: value.memorySummary,
    reviewSessions: value.reviewSessions ?? [],
  };
}

export class ReviewStore {
  private data: PluginData = structuredClone(DEFAULT_DATA);

  constructor(private plugin: Plugin) {}

  async load(): Promise<void> {
    const saved = (await this.plugin.loadData()) as Partial<PluginData> | null;
    const notes: Record<string, ReviewNote> = {};

    for (const [path, value] of Object.entries(saved?.notes ?? {})) {
      notes[path] = migrateNote({ ...(value as LegacyReviewNote), path });
    }

    this.data = {
      settings: { ...DEFAULT_SETTINGS, ...saved?.settings },
      notes,
    };

    await this.save();
  }

  async save(): Promise<void> {
    await this.plugin.saveData(this.data);
  }

  getSettings(): ReviewSettings {
    return this.data.settings;
  }

  async updateSettings(settings: Partial<ReviewSettings>): Promise<void> {
    this.data.settings = { ...this.data.settings, ...settings };
    await this.save();
  }

  getAllNotes(): ReviewNote[] {
    return Object.values(this.data.notes);
  }

  getNote(path: string): ReviewNote | undefined {
    return this.data.notes[path];
  }

  getDueNotes(now = Date.now()): ReviewNote[] {
    return getDueNotes(this.getAllNotes(), now);
  }

  getDueNotesByFolder(folder: string, now = Date.now()): ReviewNote[] {
    return this.getDueNotes(now).filter((note) => note.folder === folder);
  }

  getFolderGroups(now = Date.now()): FolderReviewGroup[] {
    const dueNotes = this.getDueNotes(now);
    const folders = new Map<string, ReviewNote[]>();

    for (const note of dueNotes) {
      const notes = folders.get(note.folder) ?? [];
      notes.push(note);
      folders.set(note.folder, notes);
    }

    return Array.from(folders.entries())
      .map(([folder, notes]) => ({ folder, dueCount: notes.length, notes }))
      .sort((a, b) => b.dueCount - a.dueCount || a.folder.localeCompare(b.folder));
  }

  getReviewTree(now = Date.now(), includeDisabled = false): ReviewTreeNode[] {
    return buildReviewTree(this.getAllNotes(), now, includeDisabled);
  }

  async trackNote(file: TFile, now = Date.now()): Promise<ReviewNote | null> {
    const existing = this.data.notes[file.path];
    const title = file.basename;
    const folder = topLevelFolder(file.path);

    if (existing) {
      existing.title = title;
      existing.folder = folder;
      existing.reviewEnabled = existing.reviewEnabled ?? true;
      await this.save();
      return existing;
    }

    const note: ReviewNote = {
      path: file.path,
      folder,
      title,
      reviewEnabled: true,
      createdAt: now,
      nextReviewAt: now + Math.max(1, this.data.settings.hardIntervalMinutes) * 60_000,
      reviewCount: 0,
      reviewSessions: [],
    };

    this.data.notes[file.path] = note;
    await this.save();
    return note;
  }

  async setReviewEnabled(path: string, enabled: boolean): Promise<ReviewNote> {
    const note = this.data.notes[path];
    if (!note) throw new Error("Review note not found");
    note.reviewEnabled = enabled;
    await this.save();
    return note;
  }

  async removeNote(path: string): Promise<void> {
    delete this.data.notes[path];
    await this.save();
  }

  getLatestSession(notePath: string): ReviewSession | null {
    const note = this.data.notes[notePath];
    if (!note || note.reviewSessions.length === 0) return null;
    return note.reviewSessions[note.reviewSessions.length - 1];
  }

  async startSession(
    notePath: string,
    opening: ReviewOpening,
    now = Date.now(),
    mode: ReviewMode = "idea_reconstruction",
  ): Promise<ReviewSession> {
    const note = this.data.notes[notePath];
    if (!note) throw new Error("Review note not found");

    const session: ReviewSession = {
      id: makeSessionId(now),
      mode,
      openingSummary: opening.noteSummary,
      coreSkeleton: opening.coreSkeleton,
      firstPrinciple: opening.firstPrinciple,
      suggestedApproach: opening.suggestedApproach,
      transcript: [createReviewMessage("agent", opening.openingMessage, now)],
      startedAt: now,
    };

    note.reviewSessions.push(session);
    await this.save();
    return session;
  }

  async startManualSession(notePath: string, now = Date.now()): Promise<ReviewSession> {
    const note = this.data.notes[notePath];
    if (!note) throw new Error("Review note not found");

    const session: ReviewSession = {
      id: makeSessionId(now),
      mode: "idea_reconstruction",
      transcript: [],
      startedAt: now,
    };

    note.reviewSessions.push(session);
    await this.save();
    return session;
  }

  async appendMessage(notePath: string, sessionId: string, message: ReviewMessage): Promise<ReviewSession> {
    const session = this.findSession(notePath, sessionId);
    session.transcript.push(message);
    await this.save();
    return session;
  }

  async changeSessionMode(notePath: string, sessionId: string, mode: ReviewMode): Promise<ReviewSession> {
    const session = this.findSession(notePath, sessionId);
    session.mode = mode;
    await this.save();
    return session;
  }

  async finishSession(notePath: string, sessionId: string, result: FinishReviewResult, now = Date.now()): Promise<ReviewNote> {
    const note = this.data.notes[notePath];
    if (!note) throw new Error("Review note not found");

    const session = this.findSession(notePath, sessionId);
    session.score = result.score;
    session.feedback = result.feedback;
    session.summary = result.summary;
    session.finishedAt = now;

    const updated: ReviewNote = {
      ...note,
      lastReviewedAt: now,
      nextReviewAt: calculateNextReview(result.score, now),
      reviewCount: note.reviewCount + 1,
      lastScore: result.score,
      lastFeedback: result.feedback,
      lastReviewMode: session.mode,
      memorySummary: result.summary,
    };

    this.data.notes[notePath] = updated;
    await this.save();
    return updated;
  }

  async finishSessionWithRating(
    notePath: string,
    sessionId: string,
    rating: ReviewRating,
    now = Date.now(),
  ): Promise<ReviewNote> {
    const note = this.data.notes[notePath];
    if (!note) throw new Error("Review note not found");

    const session = this.findSession(notePath, sessionId);
    const score = scoreFromRating(rating);
    const ratingLabel = labelForRating(rating);
    const summary = summarizeSessionTranscript(session, `Self-rated ${ratingLabel}.`);
    const feedback = `You rated this review as ${ratingLabel}.`;

    session.score = score;
    session.feedback = feedback;
    session.summary = summary;
    session.finishedAt = now;

    const updated: ReviewNote = {
      ...note,
      lastReviewedAt: now,
      nextReviewAt: calculateNextReviewFromRating(rating, now, this.data.settings),
      reviewCount: note.reviewCount + 1,
      lastScore: score,
      lastFeedback: feedback,
      lastReviewMode: session.mode,
      memorySummary: summary,
    };

    this.data.notes[notePath] = updated;
    await this.save();
    return updated;
  }

  getRecentSummaries(note: ReviewNote, limit = 3): string[] {
    return note.reviewSessions
      .filter((session) => Boolean(session.summary))
      .slice(-limit)
      .map((session) => session.summary as string);
  }

  private findSession(notePath: string, sessionId: string): ReviewSession {
    const note = this.data.notes[notePath];
    if (!note) throw new Error("Review note not found");
    const session = note.reviewSessions.find((item) => item.id === sessionId);
    if (!session) throw new Error("Review session not found");
    return session;
  }
}
