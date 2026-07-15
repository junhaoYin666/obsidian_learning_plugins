import { PluginSettingTab, Setting } from "obsidian";
import type LearningReviewAgentPlugin from "./main";

function parsePositiveInteger(value: string, fallback: number): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export class LearningReviewSettingTab extends PluginSettingTab {
  constructor(private plugin: LearningReviewAgentPlugin) {
    super(plugin.app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const settings = this.plugin.store.getSettings();
    containerEl.empty();

    containerEl.createEl("h2", { text: "Learning Review" });
    containerEl.createEl("p", {
      text: "Local note review reminders with configurable Hard/Easy intervals.",
    });

    new Setting(containerEl)
      .setName("Auto-track new Markdown notes")
      .setDesc("Every new .md file is automatically added to the review tracker.")
      .addToggle((toggle) => {
        toggle
          .setValue(settings.autoTrackNewNotes)
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({ autoTrackNewNotes: value });
          });
      });

    new Setting(containerEl)
      .setName("Hard interval")
      .setDesc("Minutes until the next review after Hard. New notes use this interval too. Default: 1440 minutes.")
      .addText((text) => {
        text.inputEl.type = "number";
        text
          .setPlaceholder("1440")
          .setValue(String(settings.hardIntervalMinutes))
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({
              hardIntervalMinutes: parsePositiveInteger(value, 1440),
            });
          });
      });

    new Setting(containerEl)
      .setName("Easy interval")
      .setDesc("Minutes until the next review after Easy. Default: 10080 minutes.")
      .addText((text) => {
        text.inputEl.type = "number";
        text
          .setPlaceholder("10080")
          .setValue(String(settings.easyIntervalMinutes))
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({
              easyIntervalMinutes: parsePositiveInteger(value, 10080),
            });
          });
      });

    containerEl.createEl("h3", { text: "Speech transcription" });
    containerEl.createEl("p", {
      text: "Record audio in the review box, transcribe after stopping, then review the text before saving.",
    });

    containerEl.createEl("h3", { text: "Transcript structuring" });
    containerEl.createEl("p", {
      text: "DeepSeek is only used to clean and structure speech transcripts. It is not used for note review.",
    });

    new Setting(containerEl)
      .setName("DeepSeek API key")
      .setDesc("Used after speech transcription to structure the raw transcript.")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("sk-...")
          .setValue(settings.deepseekApiKey)
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({ deepseekApiKey: value.trim() });
          });
      });

    new Setting(containerEl)
      .setName("DeepSeek model")
      .setDesc("Default: deepseek-chat")
      .addText((text) => {
        text
          .setPlaceholder("deepseek-chat")
          .setValue(settings.model)
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({ model: value.trim() || "deepseek-chat" });
          });
      });

    new Setting(containerEl)
      .setName("ASR endpoint")
      .setDesc("HTTP endpoint for Doubao/Volcengine ASR. The MVP sends the recorded audio bytes directly.")
      .addText((text) => {
        text
          .setPlaceholder("https://...")
          .setValue(settings.asrEndpoint)
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({ asrEndpoint: value.trim() });
          });
      });

    new Setting(containerEl)
      .setName("ASR App ID")
      .setDesc("Sent as X-Api-App-Id.")
      .addText((text) => {
        text
          .setPlaceholder("app id")
          .setValue(settings.asrAppId)
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({ asrAppId: value.trim() });
          });
      });

    new Setting(containerEl)
      .setName("ASR access token")
      .setDesc("Sent as Authorization: Bearer <token>.")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("token")
          .setValue(settings.asrAccessToken)
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({ asrAccessToken: value.trim() });
          });
      });

    new Setting(containerEl)
      .setName("ASR cluster")
      .setDesc("Sent as X-Api-Cluster. Leave empty if your endpoint does not need it.")
      .addText((text) => {
        text
          .setPlaceholder("volcengine input cluster")
          .setValue(settings.asrCluster)
          .onChange(async (value) => {
            await this.plugin.store.updateSettings({ asrCluster: value.trim() });
          });
      });
  }
}
