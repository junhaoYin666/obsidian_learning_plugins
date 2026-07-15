import { requestUrl } from "obsidian";
import type { ReviewSettings } from "./types";

type ChatCompletionResponse = {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
};

export class TranscriptClient {
  constructor(private settings: ReviewSettings) {}

  async structureTranscript(rawTranscript: string): Promise<string> {
    const raw = rawTranscript.trim();
    if (!raw) return raw;
    if (!this.settings.deepseekApiKey.trim()) {
      throw new Error("DeepSeek API key is missing. Configure it in plugin settings.");
    }

    const response = await requestUrl({
      url: "https://api.deepseek.com/chat/completions",
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.settings.deepseekApiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.settings.model.trim() || "deepseek-chat",
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content:
              "You structure speech transcripts into clean review notes. Do not add facts. Keep the user's meaning, uncertainty, and language. Remove filler words and repetition. Output only concise Markdown.",
          },
          {
            role: "user",
            content: `Structure this transcript for a study review note:\n\n${raw}`,
          },
        ],
      }),
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`DeepSeek transcript structuring failed with status ${response.status}`);
    }

    const json = response.json as ChatCompletionResponse;
    const content = json.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error("DeepSeek returned an empty structured transcript.");
    return content;
  }
}
