import { Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { LearningReviewSettingTab } from "./settingsTab";
import { ReviewStore } from "./reviewStore";
import { REVIEW_VIEW_TYPE, ReviewView } from "./reviewView";

export default class LearningReviewAgentPlugin extends Plugin {
  store!: ReviewStore;

  async onload(): Promise<void> {
    this.store = new ReviewStore(this);
    await this.store.load();

    this.registerView(REVIEW_VIEW_TYPE, (leaf: WorkspaceLeaf) => new ReviewView(leaf, this));
    this.addSettingTab(new LearningReviewSettingTab(this));

    this.addRibbonIcon("brain", "Open Learning Review", () => this.activateReviewView());

    this.addCommand({
      id: "open-learning-review",
      name: "Open Review Panel",
      callback: () => this.activateReviewView(),
    });

    this.addCommand({
      id: "track-current-note",
      name: "Track current note for review",
      callback: async () => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") {
          new Notice("Open a Markdown note first.");
          return;
        }
        const note = await this.store.trackNote(file);
        new Notice(note ? `Tracked ${file.basename}.` : `Could not track ${file.basename}.`);
        this.refreshReviewViews();
      },
    });

    this.addCommand({
      id: "index-existing-markdown-notes",
      name: "Index existing Markdown notes by folder",
      callback: async () => {
        const count = await this.indexExistingMarkdownNotes();
        new Notice(`Tracked ${count} Markdown notes.`);
        this.refreshReviewViews();
      },
    });

    this.registerEvent(
      this.app.vault.on("create", async (file) => {
        if (!(file instanceof TFile)) return;
        if (file.extension !== "md") return;
        if (!this.store.getSettings().autoTrackNewNotes) return;
        await this.store.trackNote(file);
        this.refreshReviewViews();
      }),
    );

    this.registerEvent(
      this.app.vault.on("delete", async (file) => {
        if (!(file instanceof TFile)) return;
        await this.store.removeNote(file.path);
        this.refreshReviewViews();
      }),
    );
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(REVIEW_VIEW_TYPE);
  }

  async activateReviewView(): Promise<void> {
    const leaves = this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE);
    let leaf = leaves[0];
    if (!leaf) leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
    await leaf.setViewState({ type: REVIEW_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  async indexExistingMarkdownNotes(): Promise<number> {
    const files = this.app.vault.getMarkdownFiles();
    let count = 0;
    for (const file of files) {
      const note = await this.store.trackNote(file);
      if (note) count += 1;
    }
    return count;
  }

  refreshReviewViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof ReviewView) view.refresh();
    }
  }
}
