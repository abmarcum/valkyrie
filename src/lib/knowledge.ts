import { prisma } from "./db";

export interface KnowledgeDocMatch {
  id: string;
  title: string;
  category: string;
  tags: string;
  score: number;
  snippet: string;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_/-]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

/**
 * Zero-dependency BM25-inspired lexical retriever over Enterprise Knowledge Base documents.
 * Runs cleanly on standard PostgreSQL with zero pgvector extension requirements.
 */
export function rankKnowledgeDocs(
  query: string,
  docs: Array<{ id: string; title: string; category: string; tags: string; content: string }>,
  topK: number = 3
): KnowledgeDocMatch[] {
  if (docs.length === 0) return [];
  const queryTerms = Array.from(new Set(tokenize(query)));
  if (queryTerms.length === 0) {
    return docs.slice(0, topK).map((d) => ({
      id: d.id,
      title: d.title,
      category: d.category,
      tags: d.tags,
      score: 1,
      snippet: d.content.slice(0, 3500),
    }));
  }

  const df = new Map<string, number>();
  const docTokens = docs.map((d) => {
    const titleWords = tokenize(`${d.title} ${d.category} ${d.tags}`);
    const bodyWords = tokenize(d.content.slice(0, 20_000));
    const unique = new Set([...titleWords, ...bodyWords]);
    for (const term of queryTerms) {
      if (unique.has(term)) df.set(term, (df.get(term) || 0) + 1);
    }
    return { doc: d, titleWords, bodyWords };
  });

  const N = docs.length;
  const scored: KnowledgeDocMatch[] = [];

  for (const entry of docTokens) {
    const titleCounts = new Map<string, number>();
    const bodyCounts = new Map<string, number>();
    for (const w of entry.titleWords) titleCounts.set(w, (titleCounts.get(w) || 0) + 1);
    for (const w of entry.bodyWords) bodyCounts.set(w, (bodyCounts.get(w) || 0) + 1);

    let score = 0;
    for (const term of queryTerms) {
      const idf = Math.log((N + 1) / ((df.get(term) || 0) + 1)) + 1;
      const tfTitle = titleCounts.get(term) || 0;
      const tfBody = bodyCounts.get(term) || 0;
      score += idf * (tfTitle * 3.0 + Math.min(tfBody, 8) * 0.6);
    }

    if (score > 0) {
      scored.push({
        id: entry.doc.id,
        title: entry.doc.title,
        category: entry.doc.category,
        tags: entry.doc.tags,
        score: Number(score.toFixed(3)),
        snippet: entry.doc.content.slice(0, 3500),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

export async function retrieveKnowledgeContext(
  tenantId: string,
  query: string,
  topK: number = 3
): Promise<{ matches: KnowledgeDocMatch[]; formattedContext: string }> {
  try {
    const docs = await prisma.knowledgeDoc.findMany({
      where: { tenantId },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: { id: true, title: true, category: true, tags: true, content: true },
    });
    const matches = rankKnowledgeDocs(query, docs, topK);
    if (matches.length === 0) {
      return { matches: [], formattedContext: "" };
    }
    const formattedContext = [
      "## Enterprise Knowledge Base & Golden Templates (Organization Standards)",
      ...matches.map(
        (m) => `### [${m.category.toUpperCase()}] ${m.title}${m.tags ? ` (${m.tags})` : ""}\n${m.snippet}`
      ),
    ].join("\n\n");
    return { matches, formattedContext: formattedContext.slice(0, 10_000) };
  } catch {
    return { matches: [], formattedContext: "" };
  }
}
