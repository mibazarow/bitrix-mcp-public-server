import { CONFIG } from "../utils/config.js";

export type EmbeddingProfile =
  | "docs_query"
  | "docs_passage"
  | "site_query"
  | "site_passage"
  | "code_query"
  | "generic";

const TIMEOUT_MS = 60000;
export const EMBEDDING_BATCH_SIZE = 32;

// Пакетный вызов: один POST на до 32 текстов. Возвращает null, если сервер
// пакет не принимает или ответ не той формы — тогда вызывающий код уходит
// на поштучный postEmbed.
async function postEmbedBatch(
  texts: string[],
  profile: EmbeddingProfile
): Promise<(Float32Array | null)[] | null> {
  try {
    const response = await fetch(`${CONFIG.embeddingsUrl}/embed/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texts, profile, dim: CONFIG.embeddingDim }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data = await response.json() as { embeddings?: number[][] };
    if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) return null;
    return data.embeddings.map((v) => new Float32Array(v));
  } catch {
    return null;
  }
}

async function postEmbed(text: string, profile: EmbeddingProfile): Promise<Float32Array | null> {
  try {
    const response = await fetch(`${CONFIG.embeddingsUrl}/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, profile, dim: CONFIG.embeddingDim }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data = await response.json() as { embedding: number[] };
    return new Float32Array(data.embedding);
  } catch {
    return null;
  }
}

export async function getEmbedding(
  text: string,
  profile: EmbeddingProfile = "docs_passage"
): Promise<Float32Array | null> {
  return postEmbed(text, profile);
}

export async function getEmbeddings(
  texts: string[],
  profile: EmbeddingProfile = "docs_passage"
): Promise<(Float32Array | null)[]> {
  // Сервер принимает до 32 текстов за раз (/embed/batch) — поштучно 23k чанков
  // считались бы часами: один POST на чанк вместо одного на 32.
  const result: (Float32Array | null)[] = [];
  for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBEDDING_BATCH_SIZE);
    const batchResult = await postEmbedBatch(batch, profile);
    if (batchResult) {
      result.push(...batchResult);
    } else {
      for (const text of batch) {
        result.push(await postEmbed(text, profile));
      }
    }
  }
  return result;
}
