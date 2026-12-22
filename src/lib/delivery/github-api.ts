import { isValidFilePath, normalizeVirtualPath } from "../codegen/path-safety";

export interface GithubPushResult {
  success: boolean;
  branch?: string;
  commitSha?: string;
  prUrl?: string;
  prNumber?: number;
  message: string;
}

export interface GithubImportResult {
  success: boolean;
  detectedLanguage: string;
  files: Array<{ path: string; content: string }>;
  message: string;
}

export function extractGithubRepoPath(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let repoPath = rawUrl.trim();
  if (repoPath.startsWith("https://github.com/")) {
    repoPath = repoPath.slice("https://github.com/".length);
  } else if (repoPath.startsWith("http://github.com/")) {
    repoPath = repoPath.slice("http://github.com/".length);
  } else if (repoPath.startsWith("github.com/")) {
    repoPath = repoPath.slice("github.com/".length);
  }
  repoPath = repoPath.replace(/\.git$/, "").replace(/\/+$/, "");
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repoPath) || repoPath.includes("..")) {
    return null;
  }
  return repoPath;
}

function ghHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
    "User-Agent": "Valkyrie-Vercel-Platform/2.0",
  };
}

/**
 * Pure-HTTPS GitHub Git Data API atomic branch push & Pull Request creator.
 * Requires zero local `git` binary — runs natively inside Vercel Serverless/Fluid Functions.
 */
export async function pushFilesAndCreatePr(params: {
  repoUrl: string;
  token: string;
  branchName: string;
  commitMessage: string;
  prTitle: string;
  prBody: string;
  files: Array<{ path: string; content: string }>;
  openPullRequest?: boolean;
}): Promise<GithubPushResult> {
  const repoPath = extractGithubRepoPath(params.repoUrl);
  if (!repoPath) {
    return {
      success: false,
      message: "Invalid GitHub repository URL. Expected format: https://github.com/owner/repo",
    };
  }
  if (!params.token) {
    return {
      success: false,
      message: "GitHub token is not configured. Set GITHUB_TOKEN or configure it in /admin.",
    };
  }
  if (!/^[a-zA-Z0-9/_.-]{1,120}$/.test(params.branchName) || params.branchName.includes("..")) {
    return { success: false, message: "Invalid target branch name." };
  }
  if (params.files.length === 0) {
    return { success: false, message: "No workspace files available to push." };
  }

  const headers = ghHeaders(params.token);
  const apiBase = `https://api.github.com/repos/${repoPath}`;

  try {
    // 1. Discover default branch and base commit SHA
    const repoRes = await fetch(apiBase, { headers, signal: AbortSignal.timeout(15_000) });
    if (!repoRes.ok) {
      const err = await repoRes.text();
      return { success: false, message: `GitHub repo lookup failed (${repoRes.status}): ${err.slice(0, 200)}` };
    }
    const repoData = (await repoRes.json()) as { default_branch?: string };
    const baseBranch = repoData.default_branch || "main";

    let baseCommitSha: string | null = null;
    let baseTreeSha: string | null = null;

    const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(baseBranch)}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (refRes.ok) {
      const refData = (await refRes.json()) as { object?: { sha?: string } };
      baseCommitSha = refData.object?.sha || null;
      if (baseCommitSha) {
        const commitRes = await fetch(`${apiBase}/git/commits/${baseCommitSha}`, {
          headers,
          signal: AbortSignal.timeout(15_000),
        });
        if (commitRes.ok) {
          const commitData = (await commitRes.json()) as { tree?: { sha?: string } };
          baseTreeSha = commitData.tree?.sha || null;
        }
      }
    }

    // 2. Create a Git Tree containing all workspace files (inline content)
    const treeEntries = params.files
      .map((f) => ({ path: normalizeVirtualPath(f.path), content: f.content }))
      .filter((f) => isValidFilePath(f.path))
      .map((f) => ({
        path: f.path,
        mode: "100644" as const,
        type: "blob" as const,
        content: f.content,
      }));

    const treePayload: Record<string, unknown> = { tree: treeEntries };
    if (baseTreeSha) {
      treePayload.base_tree = baseTreeSha;
    }

    const treeRes = await fetch(`${apiBase}/git/trees`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify(treePayload),
    });
    if (!treeRes.ok) {
      const err = await treeRes.text();
      return { success: false, message: `Failed to create Git tree (${treeRes.status}): ${err.slice(0, 200)}` };
    }
    const treeData = (await treeRes.json()) as { sha: string };

    // 3. Create Commit
    const commitPayload: Record<string, unknown> = {
      message: params.commitMessage,
      tree: treeData.sha,
      parents: baseCommitSha ? [baseCommitSha] : [],
    };
    const newCommitRes = await fetch(`${apiBase}/git/commits`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify(commitPayload),
    });
    if (!newCommitRes.ok) {
      const err = await newCommitRes.text();
      return { success: false, message: `Failed to create Git commit (${newCommitRes.status}): ${err.slice(0, 200)}` };
    }
    const newCommitData = (await newCommitRes.json()) as { sha: string };
    const commitSha = newCommitData.sha;

    // 4. Create or force-update target branch ref
    const targetBranch = params.openPullRequest === false ? baseBranch : params.branchName;
    const existingBranchRes = await fetch(
      `${apiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`,
      { headers, signal: AbortSignal.timeout(15_000) }
    );

    if (existingBranchRes.ok) {
      const patchRefRes = await fetch(
        `${apiBase}/git/refs/heads/${encodeURIComponent(targetBranch)}`,
        {
          method: "PATCH",
          headers,
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({ sha: commitSha, force: true }),
        }
      );
      if (!patchRefRes.ok) {
        const err = await patchRefRes.text();
        return { success: false, message: `Failed to update branch '${targetBranch}': ${err.slice(0, 200)}` };
      }
    } else {
      const createRefRes = await fetch(`${apiBase}/git/refs`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ ref: `refs/heads/${targetBranch}`, sha: commitSha }),
      });
      if (!createRefRes.ok) {
        const err = await createRefRes.text();
        return { success: false, message: `Failed to create branch '${targetBranch}': ${err.slice(0, 200)}` };
      }
    }

    if (params.openPullRequest === false || targetBranch === baseBranch) {
      return {
        success: true,
        branch: targetBranch,
        commitSha,
        message: `Pushed ${treeEntries.length} file(s) to ${repoPath}@${targetBranch} (${commitSha.slice(0, 7)}).`,
      };
    }

    // 5. Open or update Pull Request
    const prRes = await fetch(`${apiBase}/pulls`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        title: params.prTitle,
        head: targetBranch,
        base: baseBranch,
        body: params.prBody,
      }),
    });

    if (prRes.ok) {
      const pr = (await prRes.json()) as { html_url: string; number: number };
      return {
        success: true,
        branch: targetBranch,
        commitSha,
        prUrl: pr.html_url,
        prNumber: pr.number,
        message: `Opened Pull Request #${pr.number}: ${pr.html_url}`,
      };
    }

    if (prRes.status === 422) {
      const owner = repoPath.split("/")[0];
      const listRes = await fetch(
        `${apiBase}/pulls?state=open&head=${encodeURIComponent(`${owner}:${targetBranch}`)}`,
        { headers, signal: AbortSignal.timeout(15_000) }
      );
      if (listRes.ok) {
        const existing = (await listRes.json()) as Array<{ number: number; html_url: string }>;
        if (existing.length > 0) {
          await fetch(`${apiBase}/pulls/${existing[0].number}`, {
            method: "PATCH",
            headers,
            signal: AbortSignal.timeout(15_000),
            body: JSON.stringify({ title: params.prTitle, body: params.prBody }),
          }).catch(() => {});
          return {
            success: true,
            branch: targetBranch,
            commitSha,
            prUrl: existing[0].html_url,
            prNumber: existing[0].number,
            message: `Updated Pull Request #${existing[0].number}: ${existing[0].html_url}`,
          };
        }
      }
    }

    const prErr = await prRes.text();
    return {
      success: true,
      branch: targetBranch,
      commitSha,
      message: `Pushed branch '${targetBranch}' (${commitSha.slice(0, 7)}), but PR creation returned ${prRes.status}: ${prErr.slice(0, 180)}`,
    };
  } catch (err) {
    return {
      success: false,
      message: `GitHub API error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Pure-HTTPS brownfield GitHub repository importer using GitHub Trees & Blobs API.
 */
export async function importGithubRepository(params: {
  repoUrl: string;
  token?: string;
  maxFiles?: number;
}): Promise<GithubImportResult> {
  const repoPath = extractGithubRepoPath(params.repoUrl);
  if (!repoPath) {
    return {
      success: false,
      detectedLanguage: "typescript",
      files: [],
      message: "Only public or authorized GitHub HTTPS repository URLs are supported.",
    };
  }

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Valkyrie-Vercel-Platform/2.0",
    ...(params.token ? { Authorization: `Bearer ${params.token}` } : {}),
  };

  const apiBase = `https://api.github.com/repos/${repoPath}`;
  const maxFiles = params.maxFiles ?? 45;

  try {
    const repoRes = await fetch(apiBase, { headers, signal: AbortSignal.timeout(15_000) });
    if (!repoRes.ok) {
      return {
        success: false,
        detectedLanguage: "typescript",
        files: [],
        message: `Unable to access GitHub repository '${repoPath}' (HTTP ${repoRes.status}).`,
      };
    }
    const repoData = (await repoRes.json()) as { default_branch?: string };
    const defaultBranch = repoData.default_branch || "main";

    const treeRes = await fetch(
      `${apiBase}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`,
      { headers, signal: AbortSignal.timeout(20_000) }
    );
    if (!treeRes.ok) {
      return {
        success: false,
        detectedLanguage: "typescript",
        files: [],
        message: `Failed to fetch repository tree (HTTP ${treeRes.status}).`,
      };
    }
    const treeData = (await treeRes.json()) as {
      tree?: Array<{ path: string; type: string; size?: number; sha: string }>;
    };

    const skippedPrefixes = ["node_modules/", ".git/", "dist/", "build/", "vendor/", "target/", ".next/", "__pycache__/"];
    const candidates = (treeData.tree || [])
      .filter((entry) => entry.type === "blob")
      .filter((entry) => (entry.size || 0) <= 200_000)
      .filter((entry) => !skippedPrefixes.some((p) => entry.path.startsWith(p)))
      .filter((entry) => isValidFilePath(entry.path))
      .slice(0, maxFiles);

    const files: Array<{ path: string; content: string }> = [];
    // Fetch blobs in bounded batches of 8
    for (let i = 0; i < candidates.length; i += 8) {
      const batch = candidates.slice(i, i + 8);
      const fetched = await Promise.all(
        batch.map(async (item) => {
          const blobRes = await fetch(`${apiBase}/git/blobs/${item.sha}`, {
            headers,
            signal: AbortSignal.timeout(15_000),
          });
          if (!blobRes.ok) return null;
          const blob = (await blobRes.json()) as { content?: string; encoding?: string };
          if (!blob.content) return null;
          const decoded =
            blob.encoding === "base64"
              ? Buffer.from(blob.content.replace(/\n/g, ""), "base64").toString("utf-8")
              : blob.content;
          return { path: normalizeVirtualPath(item.path), content: decoded };
        })
      );
      for (const f of fetched) {
        if (f) files.push(f);
      }
    }

    const paths = new Set(files.map((f) => f.path.toLowerCase()));
    let detectedLanguage = "typescript";
    if (paths.has("go.mod")) detectedLanguage = "go";
    else if (paths.has("pom.xml") || paths.has("build.gradle")) detectedLanguage = "java";
    else if (paths.has("cmakelists.txt")) detectedLanguage = "cpp";
    else if (paths.has("requirements.txt") || paths.has("pyproject.toml")) detectedLanguage = "python";
    else if (Array.from(paths).some((p) => p.endsWith(".csproj") || p.endsWith(".sln"))) detectedLanguage = "csharp";

    return {
      success: true,
      detectedLanguage,
      files,
      message: `Imported ${files.length} file(s) from ${repoPath}@${defaultBranch} (detected: ${detectedLanguage}).`,
    };
  } catch (err) {
    return {
      success: false,
      detectedLanguage: "typescript",
      files: [],
      message: `GitHub import error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
