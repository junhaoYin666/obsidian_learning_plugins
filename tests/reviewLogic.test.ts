import { describe, expect, it, vi } from "vitest";
import { ReviewStore } from "../src/reviewStore";
import type { FinishReviewResult, ReviewNote, ReviewOpening } from "../src/types";
import {
  buildReviewTree,
  calculateNextReview,
  calculateNextReviewFromRating,
  createReviewMessage,
  getDueNotes,
  getPriority,
  isExcludedPath,
  parseJsonObject,
  topLevelFolder,
  validateFinishReviewResult,
  validateGradingResult,
  validateReviewOpening,
} from "../src/reviewLogic";

function note(overrides: Partial<ReviewNote>): ReviewNote {
  return {
    path: "Agent/note.md",
    folder: "Agent",
    title: "note",
    reviewEnabled: true,
    createdAt: 0,
    nextReviewAt: 0,
    reviewCount: 0,
    reviewSessions: [],
    ...overrides,
  };
}

function opening(overrides: Partial<ReviewOpening> = {}): ReviewOpening {
  return {
    noteSummary: "This note is about agent memory.",
    coreSkeleton: ["input", "memory", "retrieval"],
    firstPrinciple: "Useful past state should change the next action.",
    suggestedApproach: "Start by reconstructing why the memory exists.",
    openingMessage: "This note is about agent memory. I suggest rebuilding the main idea first. What problem was this note trying to solve?",
    ...overrides,
  };
}

function makeStore(initialData: unknown = null) {
  let savedData: unknown = null;
  const plugin = {
    loadData: vi.fn(async () => initialData),
    saveData: vi.fn(async (data: unknown) => {
      savedData = structuredClone(data);
    }),
  };
  const store = new ReviewStore(plugin as never);
  return { store, plugin, getSavedData: () => savedData };
}

describe("folder indexing", () => {
  it("extracts top-level folders", () => {
    expect(topLevelFolder("Agent/test.md")).toBe("Agent");
    expect(topLevelFolder("RootNote.md")).toBe("Root");
  });

  it("does not exclude markdown folders from tracking", () => {
    expect(isExcludedPath("assets/image.md")).toBe(false);
    expect(isExcludedPath("\u9644\u4ef6/file.md")).toBe(false);
    expect(isExcludedPath("\u7b14\u8bb0\u6a21\u7248/template.md")).toBe(false);
    expect(isExcludedPath("Agent/test.md")).toBe(false);
  });

  it("builds a folder and note tree", () => {
    const tree = buildReviewTree(
      [
        note({ path: "Agent/LangChain/rag.md", title: "rag", nextReviewAt: 500 }),
        note({ path: "Agent/index.md", title: "index", nextReviewAt: 2_000 }),
        note({ path: "RootNote.md", title: "RootNote", nextReviewAt: 500 }),
      ],
      1_000,
    );

    const agentFolder = tree.find((item) => item.type === "folder" && item.path === "Agent");
    const rootNote = tree.find((item) => item.type === "note" && item.path === "RootNote.md");

    expect(agentFolder?.type).toBe("folder");
    expect(rootNote?.type).toBe("note");
    expect(agentFolder?.dueCount).toBe(1);
  });

  it("keeps nested folders and includes every tracked markdown folder in the tree", () => {
    const tree = buildReviewTree(
      [
        note({ path: "Agent/LangChain/rag.md", title: "rag", nextReviewAt: 500 }),
        note({ path: "assets/skip.md", title: "skip", nextReviewAt: 500 }),
      ],
      1_000,
    );

    expect(tree).toHaveLength(2);
    const agentFolder = tree.find((item) => item.type === "folder" && item.path === "Agent");
    expect(agentFolder?.type).toBe("folder");
    if (!agentFolder || agentFolder.type !== "folder") throw new Error("expected folder");
    expect(agentFolder.children[0]).toMatchObject({ type: "folder", name: "LangChain", dueCount: 1 });
  });

  it("skips disabled notes unless all notes are requested", () => {
    const notes = [
      note({ path: "Agent/enabled.md", title: "enabled", nextReviewAt: 500 }),
      note({ path: "Agent/disabled.md", title: "disabled", reviewEnabled: false, nextReviewAt: 500 }),
    ];

    const reviewOnly = buildReviewTree(notes, 1_000);
    const allNotes = buildReviewTree(notes, 1_000, true);

    expect(JSON.stringify(reviewOnly)).not.toContain("disabled.md");
    expect(JSON.stringify(allNotes)).toContain("disabled.md");
    expect(allNotes[0]).toMatchObject({ dueCount: 1 });
  });
});

describe("review scheduling", () => {
  it("calculates short test intervals", () => {
    expect(calculateNextReview("correct", 1_000)).toBe(21_000);
    expect(calculateNextReview("partially_correct", 1_000)).toBe(11_000);
    expect(calculateNextReview("incorrect", 1_000)).toBe(6_000);
  });

  it("calculates Anki-style self-rating intervals", () => {
    expect(calculateNextReviewFromRating("hard", 1_000, { hardIntervalMinutes: 10, easyIntervalMinutes: 60 })).toBe(601_000);
    expect(calculateNextReviewFromRating("easy", 1_000, { hardIntervalMinutes: 10, easyIntervalMinutes: 60 })).toBe(3_601_000);
  });

  it("returns only due and enabled notes", () => {
    const due = note({ path: "Agent/due.md", nextReviewAt: 500 });
    const future = note({ path: "Agent/future.md", nextReviewAt: 2_000 });
    const disabled = note({ path: "Agent/disabled.md", nextReviewAt: 500, reviewEnabled: false });
    expect(getDueNotes([due, future, disabled], 1_000).map((item) => item.path)).toEqual(["Agent/due.md"]);
  });

  it("sorts due notes by priority, due time, then review count", () => {
    const notes = [
      note({ path: "Agent/correct.md", lastScore: "correct", nextReviewAt: 100, reviewCount: 1 }),
      note({ path: "Agent/incorrect.md", lastScore: "incorrect", nextReviewAt: 300, reviewCount: 3 }),
      note({ path: "Agent/partial.md", lastScore: "partially_correct", nextReviewAt: 200, reviewCount: 2 }),
    ];

    expect(getDueNotes(notes, 1_000).map((item) => item.path)).toEqual([
      "Agent/incorrect.md",
      "Agent/partial.md",
      "Agent/correct.md",
    ]);
  });

  it("assigns priorities from scores", () => {
    expect(getPriority(note({ lastScore: "incorrect" }))).toBe(3);
    expect(getPriority(note({ lastScore: "partially_correct" }))).toBe(2);
    expect(getPriority(note({ lastScore: "correct" }))).toBe(1);
    expect(getPriority(note({}))).toBe(0);
  });
});

describe("ReviewStore", () => {
  it("migrates old plugin data", async () => {
    const { store, getSavedData } = makeStore({ settings: {}, notes: {} });
    await store.load();
    expect(getSavedData()).toMatchObject({ notes: {} });
  });

  it("migrates old notes and old sessions without opening fields", async () => {
    const { store } = makeStore({
      settings: {},
      notes: {
        "Agent/old.md": {
          path: "Agent/old.md",
          title: "old",
          createdAt: 1,
          nextReviewAt: 2,
          reviewCount: 0,
          reviewSessions: [{ id: "old-session", mode: "context_recall", transcript: [], startedAt: 1 }],
        },
        "assets/skip.md": {
          path: "assets/skip.md",
          title: "skip",
          createdAt: 1,
          nextReviewAt: 2,
          reviewCount: 0,
        },
      },
    });

    await store.load();

    expect(store.getAllNotes()).toHaveLength(2);
    expect(store.getAllNotes()[0]).toMatchObject({ folder: "Agent", reviewEnabled: true });
    expect(store.getAllNotes()[0].reviewSessions[0]).toMatchObject({ id: "old-session" });
  });

  it("tracks markdown notes in any folder", async () => {
    const { store } = makeStore();
    await store.load();

    const result = await store.trackNote({ path: "\u9644\u4ef6/file.md", basename: "file", extension: "md" } as never);

    expect(result).not.toBeNull();
    expect(store.getAllNotes()).toHaveLength(1);
  });

  it("groups due notes by folder", async () => {
    const { store } = makeStore();
    await store.load();
    await store.trackNote({ path: "Agent/a.md", basename: "a", extension: "md" } as never, 1_000);
    await store.trackNote({ path: "TOEFL/b.md", basename: "b", extension: "md" } as never, 1_000);

    const groups = store.getFolderGroups(86_402_000);

    expect(groups.map((group) => group.folder).sort()).toEqual(["Agent", "TOEFL"]);
    expect(groups.every((group) => group.dueCount === 1)).toBe(true);
  });

  it("tracks new notes with the configured hard interval", async () => {
    const { store } = makeStore({ settings: { hardIntervalMinutes: 30 }, notes: {} });
    await store.load();

    const tracked = await store.trackNote({ path: "Agent/a.md", basename: "a", extension: "md" } as never, 1_000);

    expect(tracked?.nextReviewAt).toBe(1_801_000);
  });

  it("returns a full review tree", async () => {
    const { store } = makeStore();
    await store.load();
    await store.trackNote({ path: "Agent/LangChain/rag.md", basename: "rag", extension: "md" } as never, 1_000);
    await store.trackNote({ path: "Agent/index.md", basename: "index", extension: "md" } as never, 3_000);

    const tree = store.getReviewTree(86_402_000);

    expect(tree[0]).toMatchObject({ type: "folder", path: "Agent", dueCount: 1 });
  });

  it("can disable and re-enable note review", async () => {
    const { store } = makeStore();
    await store.load();
    await store.trackNote({ path: "Agent/a.md", basename: "a", extension: "md" } as never, 1_000);

    await store.setReviewEnabled("Agent/a.md", false);
    expect(store.getDueNotes(86_402_000)).toHaveLength(0);
    expect(store.getReviewTree(86_402_000)).toHaveLength(0);
    expect(store.getReviewTree(86_402_000, true)[0]).toMatchObject({ dueCount: 0 });

    await store.setReviewEnabled("Agent/a.md", true);
    expect(store.getDueNotes(86_402_000)).toHaveLength(1);
  });

  it("returns the latest session for a note", async () => {
    const { store } = makeStore();
    await store.load();
    await store.trackNote({ path: "Agent/a.md", basename: "a", extension: "md" } as never, 1_000);

    const first = await store.startSession("Agent/a.md", opening({ openingMessage: "First" }), 2_000);
    const second = await store.startSession("Agent/a.md", opening({ openingMessage: "Second" }), 3_000);

    expect(store.getLatestSession("Agent/a.md")?.id).toBe(second.id);
    expect(store.getLatestSession("missing.md")).toBeNull();
    expect(first.id).not.toBe(second.id);
  });

  it("finishes a session using Anki-style self rating", async () => {
    const { store } = makeStore();
    await store.load();
    await store.trackNote({ path: "Agent/a.md", basename: "a", extension: "md" } as never, 1_000);
    const session = await store.startSession("Agent/a.md", opening(), 2_000);

    const updated = await store.finishSessionWithRating("Agent/a.md", session.id, "easy", 5_000);

    expect(updated.reviewCount).toBe(1);
    expect(updated.lastScore).toBe("correct");
    expect(updated.nextReviewAt).toBe(604_805_000);
    expect(updated.memorySummary).toBe("Self-rated Easy.");
    expect(updated.reviewSessions[0].summary).toBe("Self-rated Easy.");
  });

  it("starts a manual local review session and saves review notes", async () => {
    const { store } = makeStore();
    await store.load();
    await store.trackNote({ path: "Agent/a.md", basename: "a", extension: "md" } as never, 1_000);

    const session = await store.startManualSession("Agent/a.md", 2_000);
    await store.appendMessage("Agent/a.md", session.id, createReviewMessage("user", "I recalled the core idea.", 3_000));
    const updated = await store.finishSessionWithRating("Agent/a.md", session.id, "hard", 4_000);

    expect(updated.reviewCount).toBe(1);
    expect(updated.lastScore).toBe("partially_correct");
    expect(updated.memorySummary).toBe("I recalled the core idea.");
    expect(updated.reviewSessions[0].transcript).toHaveLength(1);
    expect(updated.reviewSessions[0].finishedAt).toBe(4_000);
  });

  it("starts a personal review session and finishes it", async () => {
    const { store } = makeStore();
    await store.load();
    const tracked = await store.trackNote({ path: "Agent/a.md", basename: "a", extension: "md" } as never, 1_000);
    expect(tracked).not.toBeNull();

    const session = await store.startSession("Agent/a.md", opening(), 2_000);
    await store.appendMessage("Agent/a.md", session.id, createReviewMessage("user", "Answer", 3_000));
    await store.appendMessage("Agent/a.md", session.id, createReviewMessage("agent", "Follow-up", 4_000));

    const result: FinishReviewResult = {
      score: "partially_correct",
      feedback: "Good direction.",
      missingPoints: ["context"],
      recoveredThoughts: ["main idea"],
      nextActionHint: "Reconnect the note to its folder context.",
      summary: "Recovered the main idea but missed context.",
    };

    const updated = await store.finishSession("Agent/a.md", session.id, result, 5_000);

    expect(updated.reviewCount).toBe(1);
    expect(updated.lastScore).toBe("partially_correct");
    expect(updated.nextReviewAt).toBe(15_000);
    expect(updated.memorySummary).toBe(result.summary);
    expect(updated.reviewSessions[0].openingSummary).toBe(opening().noteSummary);
    expect(updated.reviewSessions[0].coreSkeleton).toEqual(opening().coreSkeleton);
    expect(updated.reviewSessions[0].firstPrinciple).toBe(opening().firstPrinciple);
    expect(updated.reviewSessions[0].suggestedApproach).toBe(opening().suggestedApproach);
    expect(updated.reviewSessions[0].transcript).toHaveLength(3);
    expect(updated.reviewSessions[0].summary).toBe(result.summary);
  });
});

describe("LLM output validation", () => {
  it("parses fenced JSON", () => {
    expect(parseJsonObject("```json\n{\"a\":1}\n```")).toEqual({ a: 1 });
  });

  it("validates ReviewOpening", () => {
    expect(validateReviewOpening(opening())).toMatchObject({
      noteSummary: "This note is about agent memory.",
      coreSkeleton: ["input", "memory", "retrieval"],
    });
  });

  it("rejects invalid ReviewOpening", () => {
    expect(() => validateReviewOpening({ noteSummary: "x", openingMessage: "y" })).toThrow(/coreSkeleton/);
  });

  it("validates GradingResult", () => {
    expect(
      validateGradingResult({
        score: "partially_correct",
        feedback: "Good direction.",
        missingPoints: ["context"],
        recoveredThoughts: ["main idea"],
        nextActionHint: "Review the context next time.",
      }),
    ).toMatchObject({ score: "partially_correct" });
  });

  it("validates finish result summary", () => {
    expect(
      validateFinishReviewResult({
        score: "correct",
        feedback: "good",
        missingPoints: [],
        recoveredThoughts: ["context"],
        nextActionHint: "next",
        summary: "Recovered context well.",
      }),
    ).toMatchObject({ summary: "Recovered context well." });
  });
});
