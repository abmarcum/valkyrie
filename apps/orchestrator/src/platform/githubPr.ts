export interface CreatePrParams {
  repoPath: string; // "owner/repo"
  token: string;
  headBranch: string;
  baseBranch?: string;
  title: string;
  body: string;
}

export interface CreatePrResult {
  success: boolean;
  prUrl?: string;
  prNumber?: number;
  message: string;
}

/**
 * Opens (or updates an existing) GitHub Pull Request for a pushed Valkyrie feature branch.
 */
export async function createOrUpdatePullRequest(params: CreatePrParams): Promise<CreatePrResult> {
  const { repoPath, token, headBranch, baseBranch = "main", title, body } = params;
  if (!repoPath || !token || !headBranch) {
    return { success: false, message: "Missing repository path, GitHub token, or head branch." };
  }

  const headers = {
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json"
  };

  try {
    const createRes = await fetch(`https://api.github.com/repos/${repoPath}/pulls`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        title,
        head: headBranch,
        base: baseBranch,
        body
      })
    });

    if (createRes.ok) {
      const pr = (await createRes.json()) as any;
      return {
        success: true,
        prUrl: pr.html_url,
        prNumber: pr.number,
        message: `Opened Pull Request #${pr.number}: ${pr.html_url}`
      };
    }

    // If a PR already exists for this branch (422), look it up and update its body
    if (createRes.status === 422) {
      const owner = repoPath.split("/")[0];
      const listRes = await fetch(
        `https://api.github.com/repos/${repoPath}/pulls?state=open&head=${encodeURIComponent(`${owner}:${headBranch}`)}`,
        {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(15_000)
        }
      );
      if (listRes.ok) {
        const existingList = (await listRes.json()) as any[];
        if (Array.isArray(existingList) && existingList.length > 0) {
          const existing = existingList[0];
          await fetch(`https://api.github.com/repos/${repoPath}/pulls/${existing.number}`, {
            method: "PATCH",
            headers,
            signal: AbortSignal.timeout(15_000),
            body: JSON.stringify({ title, body })
          }).catch(() => {});
          return {
            success: true,
            prUrl: existing.html_url,
            prNumber: existing.number,
            message: `Updated existing Pull Request #${existing.number}: ${existing.html_url}`
          };
        }
      }
    }

    const errText = await createRes.text();
    return {
      success: false,
      message: `GitHub PR creation failed (${createRes.status}): ${errText.slice(0, 300)}`
    };
  } catch (err: any) {
    return {
      success: false,
      message: `GitHub PR request error: ${err?.message || "Unknown error"}`
    };
  }
}
