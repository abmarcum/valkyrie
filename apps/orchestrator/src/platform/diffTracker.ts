import fs from "fs";
import path from "path";

export interface FileDiffRecord {
  id: string;
  timestamp: string;
  filePath: string;
  agent: string;
  reason: string;
  additions: number;
  deletions: number;
  unifiedDiff: string;
}

const MAX_HISTORY_ENTRIES = 120;
const MAX_DIFF_LINES = 400;

/**
 * Pure TypeScript line-based unified diff generator (LCS with bounded fallback for large files).
 */
export function computeUnifiedDiff(
  oldText: string,
  newText: string,
  filePath: string
): { unifiedDiff: string; additions: number; deletions: number } {
  const oldLines = oldText === "" ? [] : oldText.replace(/\r\n/g, "\n").split("\n");
  const newLines = newText === "" ? [] : newText.replace(/\r\n/g, "\n").split("\n");

  const header = `--- a/${filePath}\n+++ b/${filePath}\n`;

  if (oldText === newText) {
    return { unifiedDiff: `${header}@@ -0,0 +0,0 @@\n`, additions: 0, deletions: 0 };
  }

  // Bound O(m*n) LCS table for huge files by falling back to prefix/suffix diff
  if (oldLines.length * newLines.length > 160_000) {
    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix++;
    }
    const removed = oldLines.slice(prefix, oldLines.length - suffix);
    const added = newLines.slice(prefix, newLines.length - suffix);
    const bodyLines: string[] = [
      `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`
    ];
    for (const l of removed.slice(0, MAX_DIFF_LINES / 2)) bodyLines.push(`-${l}`);
    for (const l of added.slice(0, MAX_DIFF_LINES / 2)) bodyLines.push(`+${l}`);
    return {
      unifiedDiff: header + bodyLines.join("\n") + "\n",
      additions: added.length,
      deletions: removed.length
    };
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  type Op = { kind: " " | "-" | "+"; line: string };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  let additions = 0;
  let deletions = 0;

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: " ", line: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: "-", line: oldLines[i] });
      deletions++;
      i++;
    } else {
      ops.push({ kind: "+", line: newLines[j] });
      additions++;
      j++;
    }
  }
  while (i < m) {
    ops.push({ kind: "-", line: oldLines[i++] });
    deletions++;
  }
  while (j < n) {
    ops.push({ kind: "+", line: newLines[j++] });
    additions++;
  }

  // Keep changed lines with 3 lines of surrounding context
  const CONTEXT = 3;
  const include = new Array<boolean>(ops.length).fill(false);
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].kind !== " ") {
      const start = Math.max(0, idx - CONTEXT);
      const end = Math.min(ops.length - 1, idx + CONTEXT);
      for (let k = start; k <= end; k++) include[k] = true;
    }
  }

  const outLines: string[] = [];
  let oldLineNo = 1;
  let newLineNo = 1;
  let idx = 0;

  while (idx < ops.length && outLines.length < MAX_DIFF_LINES) {
    if (!include[idx]) {
      if (ops[idx].kind === " ") {
        oldLineNo++;
        newLineNo++;
      }
      idx++;
      continue;
    }

    const hunkOldStart = oldLineNo;
    const hunkNewStart = newLineNo;
    let hunkOldCount = 0;
    let hunkNewCount = 0;
    const hunkLines: string[] = [];

    while (idx < ops.length && include[idx] && outLines.length + hunkLines.length < MAX_DIFF_LINES) {
      const op = ops[idx];
      hunkLines.push(`${op.kind}${op.line}`);
      if (op.kind === " ") {
        hunkOldCount++;
        hunkNewCount++;
        oldLineNo++;
        newLineNo++;
      } else if (op.kind === "-") {
        hunkOldCount++;
        oldLineNo++;
      } else {
        hunkNewCount++;
        newLineNo++;
      }
      idx++;
    }

    outLines.push(`@@ -${hunkOldStart},${hunkOldCount} +${hunkNewStart},${hunkNewCount} @@`);
    outLines.push(...hunkLines);
  }

  return {
    unifiedDiff: header + outLines.join("\n") + "\n",
    additions,
    deletions
  };
}

function getHistoryPath(projectDir: string): string {
  return path.join(projectDir, ".valkyrie", "history.json");
}

export function loadFileHistory(projectDir: string, filterFilePath?: string): FileDiffRecord[] {
  try {
    const historyPath = getHistoryPath(projectDir);
    if (!fs.existsSync(historyPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(historyPath, "utf-8"));
    if (!Array.isArray(parsed)) return [];
    const records = parsed as FileDiffRecord[];
    if (filterFilePath) {
      return records.filter((r) => r.filePath === filterFilePath);
    }
    return records;
  } catch {
    return [];
  }
}

export function recordFileChange(
  projectDir: string,
  params: {
    filePath: string;
    agent: string;
    before: string;
    after: string;
    reason?: string;
  }
): FileDiffRecord | null {
  if (params.before === params.after) return null;
  try {
    const metaDir = path.join(projectDir, ".valkyrie");
    fs.mkdirSync(metaDir, { recursive: true });
    const historyPath = getHistoryPath(projectDir);
    const existing = loadFileHistory(projectDir);
    const { unifiedDiff, additions, deletions } = computeUnifiedDiff(
      params.before,
      params.after,
      params.filePath
    );

    const record: FileDiffRecord = {
      id: `diff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      filePath: params.filePath,
      agent: params.agent || "System",
      reason: params.reason || "File modified",
      additions,
      deletions,
      unifiedDiff
    };

    const next = [...existing, record].slice(-MAX_HISTORY_ENTRIES);
    fs.writeFileSync(historyPath, JSON.stringify(next, null, 2), "utf-8");
    return record;
  } catch {
    return null;
  }
}
