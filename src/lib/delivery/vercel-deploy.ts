import { isValidFilePath, normalizeVirtualPath } from "../codegen/path-safety";

export interface VercelPreviewDeployResult {
  success: boolean;
  deploymentId?: string;
  previewUrl?: string;
  inspectorUrl?: string;
  message: string;
}

/**
 * Pure-HTTPS Vercel Deployments REST API client (zero CLI required).
 * Uploads generated workspace files directly to Vercel to create a live preview URL.
 */
export async function deployWorkspacePreviewToVercel(params: {
  projectName: string;
  files: Array<{ path: string; content: string }>;
  token: string;
  teamId?: string;
}): Promise<VercelPreviewDeployResult> {
  if (!params.token) {
    return {
      success: false,
      message: "Vercel deploy token is not configured. Add VERCEL_DEPLOY_TOKEN or save it in /admin.",
    };
  }

  const MAX_TOTAL_DEPLOY_BYTES = 4 * 1024 * 1024;
  let totalBytes = 0;
  const validFiles: Array<{ path: string; content: string }> = [];

  for (const raw of params.files) {
    if (validFiles.length >= 120) break;
    const clean = normalizeVirtualPath(raw.path);
    if (!isValidFilePath(clean) || clean.startsWith("docs/")) continue;
    const size = Buffer.byteLength(raw.content, "utf-8");
    if (totalBytes + size > MAX_TOTAL_DEPLOY_BYTES) continue;
    totalBytes += size;
    validFiles.push({ path: clean, content: raw.content });
  }

  if (validFiles.length === 0) {
    return { success: false, message: "No deployable application files found in workspace." };
  }

  const slug =
    params.projectName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "valkyrie-preview";

  const query = params.teamId ? `?teamId=${encodeURIComponent(params.teamId)}` : "";
  const endpoint = `https://api.vercel.com/v13/deployments${query}`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.token}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({
        name: `valkyrie-${slug}`,
        target: "preview",
        files: validFiles.map((f) => ({
          file: f.path,
          data: f.content,
          encoding: "utf-8",
        })),
        projectSettings: {
          framework: null,
        },
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      inspectorUrl?: string;
      error?: { message?: string };
    };

    if (!res.ok || !data.url) {
      return {
        success: false,
        message: `Vercel deployment API error (${res.status}): ${data.error?.message || "Check token permissions."}`,
      };
    }

    const previewUrl = data.url.startsWith("http") ? data.url : `https://${data.url}`;
    return {
      success: true,
      deploymentId: data.id,
      previewUrl,
      inspectorUrl: data.inspectorUrl,
      message: `Live preview deployment created: ${previewUrl}`,
    };
  } catch (err) {
    return {
      success: false,
      message: `Vercel deploy error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
