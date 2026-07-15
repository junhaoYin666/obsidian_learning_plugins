export type ReviewScore = "correct" | "partially_correct" | "incorrect";

export type ReviewRating = "hard" | "easy";

export type ReviewMode =
  | "context_recall"
  | "idea_reconstruction"
  | "relationship_recall"
  | "reproduction"
  | "quick_check";

export type ReviewMessage = {
  role: "agent" | "user";
  content: string;
  createdAt: number;
};

export type ReviewSession = {
  id: string;
  mode: ReviewMode;
  openingSummary?: string;
  coreSkeleton?: string[];
  firstPrinciple?: string;
  suggestedApproach?: string;
  transcript: ReviewMessage[];
  score?: ReviewScore;
  feedback?: string;
  summary?: string;
  startedAt: number;
  finishedAt?: number;
};

export type ReviewNote = {
  path: string;
  folder: string;
  title: string;
  reviewEnabled: boolean;
  createdAt: number;
  lastReviewedAt?: number;
  nextReviewAt: number;
  reviewCount: number;
  lastScore?: ReviewScore;
  lastFeedback?: string;
  lastReviewMode?: ReviewMode;
  memorySummary?: string;
  reviewSessions: ReviewSession[];
};

export type ReviewTreeNode =
  | {
      type: "folder";
      name: string;
      path: string;
      dueCount: number;
      children: ReviewTreeNode[];
    }
  | {
      type: "note";
      name: string;
      path: string;
      dueCount: number;
      note: ReviewNote;
    };

export type FolderReviewGroup = {
  folder: string;
  dueCount: number;
  notes: ReviewNote[];
};

export type ReviewOpening = {
  noteSummary: string;
  coreSkeleton: string[];
  firstPrinciple: string;
  suggestedApproach: string;
  openingMessage: string;
};

export type ReviewTask = {
  mode: ReviewMode;
  instruction: string;
  hint?: string;
  expectedFocus: string[];
  recommendationReason?: string;
};

export type GradingResult = {
  score: ReviewScore;
  feedback: string;
  missingPoints: string[];
  recoveredThoughts: string[];
  nextActionHint: string;
};

export type FinishReviewResult = GradingResult & {
  summary: string;
};

export type ReviewSettings = {
  deepseekApiKey: string;
  model: string;
  autoTrackNewNotes: boolean;
  scheduleMode: "normal";
  hardIntervalMinutes: number;
  easyIntervalMinutes: number;
  asrEndpoint: string;
  asrAppId: string;
  asrAccessToken: string;
  asrCluster: string;
};

export type PluginData = {
  settings: ReviewSettings;
  notes: Record<string, ReviewNote>;
};

export type ReviewContext = {
  notePath: string;
  title: string;
  folderPath: string;
  noteContent: string;
  outgoingLinks: string[];
  backlinks: string[];
  linkedSummaries: LinkedSummary[];
  backlinkSummaries: LinkedSummary[];
  recentSummaries: string[];
};

export type LinkedSummary = {
  path: string;
  title: string;
  excerpt: string;
};
