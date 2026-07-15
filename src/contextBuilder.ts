import type { App, TFile } from "obsidian";
import type { LinkedSummary, ReviewContext } from "./types";

const MAX_RELATED_NOTES = 5;
const EXCERPT_LENGTH = 300;

function excerpt(markdown: string): string {
  return markdown.replace(/\s+/g, " ").trim().slice(0, EXCERPT_LENGTH);
}

function folderPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "Root" : path.slice(0, index);
}

async function summaryForFile(app: App, file: TFile): Promise<LinkedSummary> {
  const content = await app.vault.cachedRead(file);
  return {
    path: file.path,
    title: file.basename,
    excerpt: excerpt(content),
  };
}

export class ContextBuilder {
  constructor(private app: App) {}

  async build(file: TFile, recentSummaries: string[] = []): Promise<ReviewContext> {
    const noteContent = await this.app.vault.cachedRead(file);
    const cache = this.app.metadataCache.getFileCache(file);
    const outgoingFiles: TFile[] = [];

    for (const link of cache?.links ?? []) {
      const linkedFile = this.app.metadataCache.getFirstLinkpathDest(link.link, file.path);
      if (linkedFile && !outgoingFiles.some((item) => item.path === linkedFile.path)) {
        outgoingFiles.push(linkedFile);
      }
    }

    const backlinkFiles: TFile[] = [];
    const resolvedLinks = this.app.metadataCache.resolvedLinks;
    for (const [sourcePath, targets] of Object.entries(resolvedLinks)) {
      if (!targets[file.path]) continue;
      const sourceFile = this.app.vault.getAbstractFileByPath(sourcePath);
      if (sourceFile instanceof Object && "extension" in sourceFile && sourceFile.extension === "md") {
        backlinkFiles.push(sourceFile as TFile);
      }
    }

    const linkedSummaries = await Promise.all(
      outgoingFiles.slice(0, MAX_RELATED_NOTES).map((linkedFile) => summaryForFile(this.app, linkedFile)),
    );
    const backlinkSummaries = await Promise.all(
      backlinkFiles.slice(0, MAX_RELATED_NOTES).map((backlinkFile) => summaryForFile(this.app, backlinkFile)),
    );

    return {
      notePath: file.path,
      title: file.basename,
      folderPath: folderPath(file.path),
      noteContent,
      outgoingLinks: outgoingFiles.map((linkedFile) => linkedFile.path),
      backlinks: backlinkFiles.map((backlinkFile) => backlinkFile.path),
      linkedSummaries,
      backlinkSummaries,
      recentSummaries,
    };
  }
}
