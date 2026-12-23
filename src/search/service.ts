import { getDocChunks } from "../docs/service.js";
import { getEmbedding } from "./embeddings.js";
import {
  searchDocChunks,
  clearDocChunks,
  loadEmbeddingsCache,
  getDocChunkEmbeddingsByContent,
  countDocChunks,
  rewriteDocChunks,
  getMeta,
  setMeta,
} from "../liveapi/storage.js";
import { CONFIG } from "../utils/config.js";

export function embeddingsSignature(): string {
  return `${CONFIG.embeddingModel}@${CONFIG.embeddingDim}`;
}

interface ChunkRow {
  filePath: string;
  chunkIndex: number;
  content: string;
  embedding: Buffer | null;
}

export async function indexAllDocs(
  onProgress?: (current: number, total: number, embedded: number) => void
): Promise<{ total: number; embedded: number; skipped: number; removed: number }> {
  const signature = embeddingsSignature();
  const storedSignature = getMeta("embeddings_signature");

  if (storedSignature !== signature) {
    clearDocChunks();
    setMeta("embeddings_signature", signature);
  }

  // Content-addressed reuse: an embedding is a pure function of chunk content,
  // so it is reused regardless of file position, ordering or renames.
  // (Upstream keyed chunks by GLOBAL array index — inserting any file shifted
  // every later key and forced a near-full re-embed on each docs update.)
  const reuseByContent: Map<string, Buffer> =
    storedSignature === signature ? getDocChunkEmbeddingsByContent() : new Map();
  const previousRowCount = storedSignature === signature ? countDocChunks() : 0;

  const chunks = getDocChunks();
  const localCounters = new Map<string, number>();
  const rows: ChunkRow[] = [];
  let embedded = 0;
  let reused = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    // File-local index: stable when other files are inserted or removed.
    const chunkIndex = localCounters.get(chunk.filePath) ?? 0;
    localCounters.set(chunk.filePath, chunkIndex + 1);

    let embeddingBuf: Buffer | null = reuseByContent.get(chunk.content) ?? null;
    if (embeddingBuf) {
      reused++;
    } else {
      const embedding = await getEmbedding(chunk.content, "docs_passage");
      embeddingBuf = embedding
        ? Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength)
        : null;
      if (embeddingBuf) embedded++;
    }

    rows.push({
      filePath: chunk.filePath,
      chunkIndex,
      content: chunk.content,
      embedding: embeddingBuf,
    });
    onProgress?.(i + 1, chunks.length, embedded);
  }

  // Atomic full rewrite: the table either reflects this run completely or
  // (on crash during the embedding phase) stays untouched.
  rewriteDocChunks(rows);
  loadEmbeddingsCache();

  return {
    total: chunks.length,
    embedded,
    skipped: reused,
    removed: Math.max(0, previousRowCount - reused),
  };
}

export async function searchDocs(query: string, limit: number = 10): Promise<any[]> {
  const embedding = await getEmbedding(query, "docs_query");
  if (!embedding) {
    return [];
  }
  return searchDocChunks(embedding, limit);
}
