import { getDocChunks } from "../docs/service.js";
import { getEmbedding, getEmbeddings, EMBEDDING_BATCH_SIZE } from "./embeddings.js";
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
  embedding: Buffer;
}

export async function indexAllDocs(
  onProgress?: (current: number, total: number, embedded: number) => void
): Promise<{ total: number; embedded: number; skipped: number; removed: number; failed: number }> {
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

  // File-local chunk index: stable when other files are inserted or removed.
  // Заодно собираем список текстов, которых нет в прошлом снимке.
  const localCounters = new Map<string, number>();
  const chunkIndexes: number[] = new Array(chunks.length);
  // Сколько чанков приходится на каждый уникальный текст: нужно и для
  // прогресса (он в чанках, а эмбеддинги считаются по текстам), и для счётчика
  // переиспользованных.
  const usageByContent = new Map<string, number>();
  let skipped = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const chunkIndex = localCounters.get(chunk.filePath) ?? 0;
    localCounters.set(chunk.filePath, chunkIndex + 1);
    chunkIndexes[i] = chunkIndex;

    usageByContent.set(chunk.content, (usageByContent.get(chunk.content) ?? 0) + 1);
    if (reuseByContent.has(chunk.content)) {
      skipped++;
    }
  }

  const missing = [...usageByContent.keys()].filter((content) => !reuseByContent.has(content));

  // Свежие эмбеддинги считаем пачками по 32 текста одним /embed/batch:
  // поштучно на 23k чанках это часы, пачками — десятки минут.
  let embedded = 0;
  let failed = 0;
  let covered = skipped;
  for (let i = 0; i < missing.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = missing.slice(i, i + EMBEDDING_BATCH_SIZE);
    const fresh = await getEmbeddings(batch, "docs_passage");
    for (let j = 0; j < batch.length; j++) {
      const vector = fresh[j];
      if (!vector) {
        failed += usageByContent.get(batch[j]) ?? 1;
        continue;
      }
      reuseByContent.set(
        batch[j],
        Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength)
      );
      embedded++;
      covered += usageByContent.get(batch[j]) ?? 1;
    }
    onProgress?.(Math.min(covered, chunks.length), chunks.length, embedded);
  }

  // Сборка строк для таблицы. Чанк без вектора не пишем: в поиске он всё
  // равно не участвует, а следующий прогон посчитает его заново.
  const rows: ChunkRow[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const embedding = reuseByContent.get(chunk.content);
    if (embedding) {
      rows.push({
        filePath: chunk.filePath,
        chunkIndex: chunkIndexes[i],
        content: chunk.content,
        embedding,
      });
    }
  }
  onProgress?.(chunks.length, chunks.length, embedded);

  // Atomic full rewrite: the table either reflects this run completely or
  // (on crash during the embedding phase) stays untouched.
  rewriteDocChunks(rows);
  loadEmbeddingsCache();

  return {
    total: chunks.length,
    embedded,
    skipped,
    removed: Math.max(0, previousRowCount - rows.length),
    failed,
  };
}

export async function searchDocs(query: string, limit: number = 10): Promise<any[]> {
  const embedding = await getEmbedding(query, "docs_query");
  if (!embedding) {
    return [];
  }
  return searchDocChunks(embedding, limit);
}
