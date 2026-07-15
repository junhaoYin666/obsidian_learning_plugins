import { requestUrl } from "obsidian";
import type { ReviewSettings } from "./types";

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findTranscript(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    const parts = value.map((item) => findTranscript(item)).filter(Boolean);
    return parts.length > 0 ? parts.join("\n") : null;
  }
  if (!isRecord(value)) return null;

  const directKeys = ["text", "transcript", "utterance", "result_text"];
  for (const key of directKeys) {
    const found = findTranscript(value[key]);
    if (found) return found;
  }

  const nestedKeys = ["result", "data", "results", "utterances", "additions"];
  for (const key of nestedKeys) {
    const found = findTranscript(value[key]);
    if (found) return found;
  }

  return null;
}

export class SpeechClient {
  constructor(private settings: ReviewSettings) {}

  async transcribe(blob: Blob): Promise<string> {
    if (!this.settings.asrEndpoint.trim()) {
      throw new Error("ASR endpoint is missing. Configure it in plugin settings.");
    }
    if (!this.settings.asrAccessToken.trim()) {
      throw new Error("ASR access token is missing. Configure it in plugin settings.");
    }

    const response = await requestUrl({
      url: this.settings.asrEndpoint.trim(),
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.settings.asrAccessToken.trim()}`,
        "X-Api-App-Id": this.settings.asrAppId.trim(),
        "X-Api-Cluster": this.settings.asrCluster.trim(),
        "Content-Type": blob.type || "audio/webm",
      },
      body: await blob.arrayBuffer(),
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`ASR request failed with status ${response.status}`);
    }

    const transcript = findTranscript(response.json);
    if (!transcript) throw new Error("ASR response did not contain transcript text.");
    return transcript;
  }
}