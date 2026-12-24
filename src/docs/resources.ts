import { getDocTree, getDocContent, listMdFiles } from "./service.js";

export function buildResourceDefinitions(): { uri: string; name: string; description: string; mimeType: string }[] {
  const resources = [
    {
      uri: "bx-docs://list",
      name: "Docs Tree",
      description: "Directory tree of documentation files",
      mimeType: "application/json",
    },
  ];
  const files = listMdFiles();
  for (const f of files) {
    resources.push({
      uri: "bx-docs://" + f,
      name: f,
      description: "Document: " + f,
      mimeType: "text/markdown",
    });
  }
  return resources;
}

// Список ресурсов пересобирается не чаще раза в минуту: обход всего дерева
// документации (~3 тыс. файлов) на каждый запрос слишком дорог, а после
// ночного git pull список должен быть свежим без перезапуска сервера.
// Раньше он строился один раз при импорте модуля — и застревал на состоянии
// на момент старта процесса.
let cachedDefinitions: ReturnType<typeof buildResourceDefinitions> | null = null;
let cachedAt = 0;
const DEFS_TTL_MS = 60_000;

export function getResourceDefinitions(): ReturnType<typeof buildResourceDefinitions> {
  const now = Date.now();
  if (!cachedDefinitions || now - cachedAt > DEFS_TTL_MS) {
    cachedDefinitions = buildResourceDefinitions();
    cachedAt = now;
  }
  return cachedDefinitions;
}

export function handleResourceRead(uri: string): { contents: { uri: string; mimeType: string; text: string }[] } {
  if (uri === "bx-docs://list") {
    return {
      contents: [{
        uri,
        mimeType: "application/json",
        text: JSON.stringify(getDocTree(), null, 2),
      }],
    };
  }

  const docPath = uri.replace("bx-docs://", "");
  const content = getDocContent(docPath);
  if (!content) {
    throw new Error("Document not found: " + docPath);
  }

  return {
    contents: [{
      uri,
      mimeType: "text/markdown",
      text: content,
    }],
  };
}
