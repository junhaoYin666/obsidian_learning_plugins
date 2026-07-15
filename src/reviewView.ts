import { ItemView, MarkdownRenderer, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type LearningReviewAgentPlugin from "./main";
import { ContextBuilder } from "./contextBuilder";
import { createReviewMessage, labelForRating } from "./reviewLogic";
import { SpeechClient } from "./speechClient";
import { TranscriptClient } from "./transcriptClient";
import type { FinishReviewResult, ReviewContext, ReviewNote, ReviewRating, ReviewSession, ReviewTreeNode } from "./types";

export const REVIEW_VIEW_TYPE = "learning-review-agent-view";

type ActiveReview = {
  note: ReviewNote;
  file: TFile;
  context: ReviewContext;
  session: ReviewSession | null;
  originalVisible: boolean;
  finished?: FinishReviewResult;
};

export class ReviewView extends ItemView {
  private review: ActiveReview | null = null;
  private selectedPath: string | null = null;
  private loadingNoteTitle: string | null = null;
  private panelError: string | null = null;
  private recording = false;
  private transcribing = false;
  private draftText = "";
  private mediaRecorder: MediaRecorder | null = null;
  private mediaStream: MediaStream | null = null;
  private audioChunks: Blob[] = [];
  private expandedFolders = new Set<string>();
  private treeTouched = false;
  private showAllNotes = false;

  constructor(leaf: WorkspaceLeaf, private plugin: LearningReviewAgentPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return REVIEW_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Learning Review";
  }

  getIcon(): string {
    return "brain";
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  refresh(): void {
    this.render();
  }

  private root(): HTMLElement {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("learning-review-agent");
    return root;
  }

  private render(): void {
    const root = this.root();
    const shell = root.createDiv({ cls: "lra-shell" });
    this.renderSidebar(shell.createDiv({ cls: "lra-sidebar" }));
    this.renderReviewPanel(shell.createDiv({ cls: "lra-chat-panel" }));
  }

  private renderSidebar(sidebar: HTMLElement): void {
    const tree = this.plugin.store.getReviewTree(Date.now(), this.showAllNotes);
    if (!this.treeTouched) this.expandDueFolders(tree);

    const totalDue = tree.reduce((sum, node) => sum + node.dueCount, 0);
    const header = sidebar.createDiv({ cls: "lra-sidebar-header" });
    const title = header.createDiv();
    title.createEl("h2", { text: "Review" });
    title.createDiv({ text: this.showAllNotes ? "All tracked notes" : "Review enabled notes", cls: "lra-muted" });
    header.createDiv({ text: String(totalDue), cls: "lra-due-badge" });

    const toolbar = sidebar.createDiv({ cls: "lra-sidebar-actions" });
    toolbar.createEl("button", { text: "Refresh" }, (button) => {
      button.onclick = () => this.render();
    });
    toolbar.createEl("button", { text: "Index notes" }, (button) => {
      button.onclick = async () => {
        const count = await this.plugin.indexExistingMarkdownNotes();
        this.treeTouched = false;
        new Notice(`Tracked ${count} Markdown notes.`);
        this.render();
      };
    });
    toolbar.createEl("button", { text: this.showAllNotes ? "Review only" : "All notes" }, (button) => {
      button.onclick = () => {
        this.showAllNotes = !this.showAllNotes;
        this.treeTouched = false;
        this.render();
      };
    });

    const treeEl = sidebar.createDiv({ cls: "lra-tree" });
    if (tree.length === 0) {
      treeEl.createDiv({ text: this.showAllNotes ? "No tracked notes. Click Index notes." : "No review-enabled notes due.", cls: "lra-empty" });
      return;
    }

    for (const node of tree) this.renderTreeNode(treeEl, node, 0);
  }

  private renderTreeNode(parent: HTMLElement, node: ReviewTreeNode, depth: number): void {
    const row = parent.createDiv({ cls: `lra-tree-row lra-tree-${node.type}` });
    row.style.setProperty("--lra-depth", String(depth));
    row.title = node.path || node.name;
    if (node.dueCount > 0) row.addClass("is-due");
    if (node.type === "note" && this.selectedPath === node.path) row.addClass("is-selected");

    const icon = row.createSpan({ cls: "lra-tree-icon" });
    if (node.type === "folder") {
      const expanded = this.expandedFolders.has(node.path);
      setIcon(icon, expanded ? "chevron-down" : "chevron-right");
      const folderIcon = row.createSpan({ cls: "lra-tree-icon" });
      setIcon(folderIcon, "folder");
      row.createSpan({ text: node.name, cls: "lra-tree-name" });
      if (node.dueCount > 0) row.createSpan({ text: String(node.dueCount), cls: "lra-tree-count" });
      row.onclick = () => {
        this.treeTouched = true;
        if (expanded) this.expandedFolders.delete(node.path);
        else this.expandedFolders.add(node.path);
        this.render();
      };

      if (expanded) {
        for (const child of node.children) this.renderTreeNode(parent, child, depth + 1);
      }
      return;
    }

    if (node.note.reviewEnabled === false) row.addClass("is-disabled");
    setIcon(icon, "file-text");
    const label = row.createSpan({ cls: "lra-tree-name" });
    label.createSpan({ text: node.name });
    const meta = row.createSpan({ cls: "lra-tree-meta" });
    meta.createSpan({ text: node.note.reviewEnabled === false ? "Ignored" : node.dueCount > 0 ? "Due" : "Later" });
    meta.createSpan({ text: `R${node.note.reviewCount}` });
    if (node.note.lastScore) meta.createSpan({ text: node.note.lastScore });

    const toggle = row.createEl("button", {
      text: node.note.reviewEnabled === false ? "Review" : "Ignore",
      cls: "lra-tree-action",
    });
    toggle.onclick = async (event) => {
      event.stopPropagation();
      const enabled = node.note.reviewEnabled === false;
      await this.plugin.store.setReviewEnabled(node.path, enabled);
      if (this.review?.note.path === node.path) this.review.note.reviewEnabled = enabled;
      new Notice(enabled ? "Review enabled." : "Review disabled.");
      this.render();
    };

    row.onclick = () => {
      void this.startReviewPanel(node.note);
    };
  }

  private expandDueFolders(nodes: ReviewTreeNode[]): void {
    for (const node of nodes) {
      if (node.type !== "folder") continue;
      if (node.dueCount > 0) this.expandedFolders.add(node.path);
      this.expandDueFolders(node.children);
    }
  }

  private renderReviewPanel(panel: HTMLElement): void {
    if (this.loadingNoteTitle) {
      this.renderPanelHeader(panel, this.loadingNoteTitle, "Loading note...");
      panel.createDiv({ text: "Loading local note...", cls: "lra-panel-empty" });
      return;
    }

    if (this.panelError) {
      this.renderPanelHeader(panel, "Review error", "Something went wrong");
      panel.createDiv({ text: this.panelError, cls: "lra-panel-error" });
      return;
    }

    if (!this.review) {
      this.renderPanelHeader(panel, "Select a note", "Choose one note from the sidebar to review.");
      panel.createDiv({ text: "Your local review notes will appear here.", cls: "lra-panel-empty" });
      return;
    }

    const { note, context, session, finished } = this.review;
    this.renderPanelHeader(panel, note.title, note.path);

    const controls = panel.createDiv({ cls: "lra-chat-controls" });
    controls.createEl("button", { text: this.review.originalVisible ? "Hide note" : "Show note" }, (button) => {
      button.onclick = () => {
        if (!this.review) return;
        this.review.originalVisible = !this.review.originalVisible;
        this.render();
      };
    });
    controls.createEl("button", { text: note.reviewEnabled === false ? "Enable review" : "Disable review" }, (button) => {
      button.onclick = async () => {
        if (!this.review) return;
        const enabled = this.review.note.reviewEnabled === false;
        const updated = await this.plugin.store.setReviewEnabled(this.review.note.path, enabled);
        this.review.note = updated;
        new Notice(enabled ? "Review enabled." : "Review disabled.");
        this.render();
      };
    });

    const messages = panel.createDiv({ cls: "lra-messages" });
    if (this.review.originalVisible) {
      const original = messages.createDiv({ cls: "lra-original" });
      original.createDiv({ text: "Original note", cls: "lra-message-role" });
      const content = original.createDiv({ cls: "lra-message-content markdown-rendered" });
      void MarkdownRenderer.render(this.plugin.app, context.noteContent, content, context.notePath, this);
    }

    if (session) this.renderSessionHistory(messages, note, session);
    if (finished) this.renderFinishResult(messages, finished);

    setTimeout(() => {
      messages.scrollTop = messages.scrollHeight;
    }, 0);

    if (!session) {
      this.renderStartReview(messages, false);
      return;
    }

    if (finished) {
      this.renderStartReview(messages, true);
      return;
    }

    this.renderComposer(panel);
  }

  private renderComposer(panel: HTMLElement): void {
    const composer = panel.createDiv({ cls: "lra-composer" });
    const answer = composer.createEl("textarea", {
      cls: "lra-answer",
      attr: { placeholder: "Write what you recalled, or use voice transcription..." },
    });
    answer.value = this.draftText;
    answer.disabled = this.transcribing;
    answer.oninput = () => {
      this.draftText = answer.value;
    };
    answer.onkeydown = (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void this.sendMessage(answer.value, sendButton);
      }
    };

    const actions = composer.createDiv({ cls: "lra-composer-actions" });
    const micButton = actions.createEl("button", {
      cls: `lra-icon-button ${this.recording ? "is-recording" : ""}`,
      attr: { "aria-label": this.recording ? "Stop recording" : "Start recording" },
    });
    setIcon(micButton, this.recording ? "square" : "mic");
    micButton.disabled = this.transcribing;
    micButton.onclick = async () => this.toggleRecording();

    const sendButton = actions.createEl("button", { cls: "lra-send-button", attr: { "aria-label": "Send" } });
    setIcon(sendButton, "arrow-up");
    sendButton.disabled = this.transcribing;
    sendButton.onclick = async () => this.sendMessage(answer.value, sendButton);

    const ratingWrap = composer.createDiv({ cls: "lra-rating-actions" });
    const ratings: ReviewRating[] = ["hard", "easy"];
    for (const rating of ratings) {
      ratingWrap.createEl("button", { text: labelForRating(rating), cls: `lra-rating-button lra-rating-${rating}` }, (button) => {
        button.disabled = this.transcribing;
        button.onclick = async () => this.finishWithRating(rating);
      });
    }

    if (this.recording || this.transcribing) {
      composer.createDiv({
        text: this.recording ? "Recording... click the mic again to transcribe." : "Transcribing and structuring...",
        cls: "lra-recording-status",
      });
    }
  }

  private renderPanelHeader(panel: HTMLElement, title: string, subtitle: string): void {
    const header = panel.createDiv({ cls: "lra-panel-header" });
    const text = header.createDiv({ cls: "lra-panel-title-wrap" });
    text.createEl("h2", { text: title, cls: "lra-panel-title" });
    if (subtitle) text.createDiv({ text: subtitle, cls: "lra-muted" });
  }

  private renderStartReview(parent: HTMLElement, hasFinishedSession: boolean): void {
    const start = parent.createDiv({ cls: "lra-start-review" });
    start.createDiv({
      text: hasFinishedSession
        ? "Previous review is preserved. Start a new round when you are ready."
        : "Start a local review session for this note.",
      cls: "lra-muted",
    });
    const button = start.createEl("button", {
      text: hasFinishedSession ? "Start new review" : "Start review",
      cls: "mod-cta",
    });
    button.onclick = () => void this.startNewReview();
  }

  private async startReviewPanel(note: ReviewNote): Promise<void> {
    this.selectedPath = note.path;
    this.review = null;
    this.panelError = null;
    this.draftText = "";
    await this.stopRecording(false);
    this.loadingNoteTitle = note.title;
    this.render();

    const file = this.plugin.app.vault.getAbstractFileByPath(note.path);
    if (!(file instanceof TFile)) {
      new Notice("Review note no longer exists.");
      await this.plugin.store.removeNote(note.path);
      this.selectedPath = null;
      this.loadingNoteTitle = null;
      this.render();
      return;
    }

    try {
      await this.plugin.app.workspace.openLinkText(note.path, "", false);
      const freshNote = this.plugin.store.getNote(note.path) ?? note;
      const recentSummaries = this.plugin.store.getRecentSummaries(freshNote, 3);
      const context = await new ContextBuilder(this.plugin.app).build(file, recentSummaries);
      const existingSession = this.plugin.store.getLatestSession(note.path);
      const finished = existingSession?.score
        ? {
            score: existingSession.score,
            feedback: existingSession.feedback ?? "",
            missingPoints: [],
            recoveredThoughts: [],
            nextActionHint: "Start a new review later if you want to update the schedule again.",
            summary: existingSession.summary ?? "",
          }
        : undefined;

      this.review = {
        note: freshNote,
        file,
        context,
        session: existingSession,
        originalVisible: false,
        finished,
      };
      this.loadingNoteTitle = null;
      this.render();
    } catch (error) {
      this.loadingNoteTitle = null;
      this.panelError = this.errorMessage(error);
      this.render();
    }
  }

  private async startNewReview(): Promise<void> {
    if (!this.review) return;

    try {
      const session = await this.plugin.store.startManualSession(this.review.note.path);
      this.review.note = this.plugin.store.getNote(this.review.note.path) ?? this.review.note;
      this.review.session = session;
      this.review.finished = undefined;
      this.render();
    } catch (error) {
      new Notice(this.errorMessage(error));
      this.render();
    }
  }

  private async sendMessage(content: string, button: HTMLButtonElement): Promise<void> {
    if (!this.review || !this.review.session) return;
    const trimmed = content.trim();
    if (!trimmed) {
      new Notice("Write a review note first.");
      return;
    }

    button.disabled = true;

    try {
      const session = await this.plugin.store.appendMessage(
        this.review.note.path,
        this.review.session.id,
        createReviewMessage("user", trimmed),
      );
      this.review.session = session;
      this.review.note = this.plugin.store.getNote(this.review.note.path) ?? this.review.note;
      this.draftText = "";
      this.render();
    } catch (error) {
      new Notice(this.errorMessage(error));
      this.render();
    }
  }

  private async toggleRecording(): Promise<void> {
    if (this.recording) {
      await this.stopRecording(true);
      return;
    }

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone recording is not available in this environment.");
      }
      this.audioChunks = [];
      this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
      this.mediaRecorder = new MediaRecorder(this.mediaStream, { mimeType });
      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) this.audioChunks.push(event.data);
      };
      this.mediaRecorder.start();
      this.recording = true;
      this.render();
    } catch (error) {
      await this.stopRecording(false);
      new Notice(this.errorMessage(error));
    }
  }

  private async stopRecording(transcribe: boolean): Promise<void> {
    const recorder = this.mediaRecorder;
    const stream = this.mediaStream;

    this.recording = false;
    this.mediaRecorder = null;
    this.mediaStream = null;

    if (recorder && recorder.state !== "inactive") {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
        recorder.stop();
      });
    }
    stream?.getTracks().forEach((track) => track.stop());

    if (!transcribe || this.audioChunks.length === 0) {
      this.audioChunks = [];
      this.render();
      return;
    }

    this.transcribing = true;
    this.render();
    try {
      const blob = new Blob(this.audioChunks, { type: this.audioChunks[0]?.type || "audio/webm" });
      const settings = this.plugin.store.getSettings();
      const transcript = await new SpeechClient(settings).transcribe(blob);
      let structured = transcript;
      try {
        structured = await new TranscriptClient(settings).structureTranscript(transcript);
      } catch (error) {
        new Notice(`Using raw transcript: ${this.errorMessage(error)}`);
      }
      this.draftText = this.draftText ? `${this.draftText}\n${structured}` : structured;
    } catch (error) {
      new Notice(this.errorMessage(error));
    } finally {
      this.audioChunks = [];
      this.transcribing = false;
      this.render();
    }
  }

  private async finishWithRating(rating: ReviewRating): Promise<void> {
    if (!this.review || !this.review.session) return;
    const sessionId = this.review.session.id;

    try {
      const updated = await this.plugin.store.finishSessionWithRating(this.review.note.path, sessionId, rating);
      const finishedSession = updated.reviewSessions.find((session) => session.id === sessionId);
      const ratingLabel = labelForRating(rating);
      const nextReviewAt = new Date(updated.nextReviewAt).toLocaleString();
      const result: FinishReviewResult = {
        score: updated.lastScore ?? "partially_correct",
        feedback: `You rated this review as ${ratingLabel}.`,
        missingPoints: [],
        recoveredThoughts: [],
        nextActionHint: `Next review: ${nextReviewAt}`,
        summary: updated.memorySummary ?? `Self-rated ${ratingLabel}.`,
      };

      this.review.note = updated;
      if (finishedSession) this.review.session = finishedSession;
      this.review.finished = result;
      this.render();
    } catch (error) {
      new Notice(this.errorMessage(error));
      this.render();
    }
  }

  private renderSessionHistory(parent: HTMLElement, note: ReviewNote, activeSession: ReviewSession): void {
    for (const session of note.reviewSessions) {
      const isActive = session.id === activeSession.id;
      const sessionBlock = parent.createDiv({ cls: `lra-session-block ${isActive ? "is-active" : ""}` });
      const started = new Date(session.startedAt).toLocaleString();
      const status = session.finishedAt ? `Finished ${new Date(session.finishedAt).toLocaleString()}` : "In progress";
      sessionBlock.createDiv({ text: `${started} · ${status}`, cls: "lra-session-title" });

      if (session.transcript.length === 0) {
        sessionBlock.createDiv({ text: "No review notes yet.", cls: "lra-muted" });
      }

      for (const message of session.transcript) {
        const bubble = sessionBlock.createDiv({ cls: `lra-message lra-message-${message.role}` });
        bubble.createDiv({ text: message.role === "user" ? "Review note" : "Previous guidance", cls: "lra-message-role" });
        const content = bubble.createDiv({ cls: "lra-message-content markdown-rendered" });
        void MarkdownRenderer.render(this.plugin.app, message.content, content, this.review?.context.notePath ?? "", this);
      }
    }
  }

  private renderFinishResult(parent: HTMLElement, result: FinishReviewResult): void {
    const card = parent.createDiv({ cls: "lra-finish-card" });
    card.createDiv({ text: this.modeLabel(result.score), cls: "lra-card-title" });
    const feedback = card.createDiv({ cls: "lra-message-content markdown-rendered" });
    void MarkdownRenderer.render(this.plugin.app, result.feedback, feedback, this.review?.context.notePath ?? "", this);
    card.createDiv({ text: `Summary: ${result.summary}`, cls: "lra-muted" });
    card.createDiv({ text: `Next: ${result.nextActionHint}`, cls: "lra-muted" });
  }

  private modeLabel(value: string): string {
    return value.replace(/_/g, " ");
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
