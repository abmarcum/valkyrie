import crypto from "crypto";
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
import { iterateEnterpriseAppWorkflow } from "@/workflows/iterate-app";
import { appendRunLog } from "@/lib/codegen/workspace-store";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { enforceRateLimit } from "@/lib/rate-limit";

const MAX_WEBHOOK_BYTES = 512 * 1024; // 512 KB
const TRUSTED_AUTHOR_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

export function verifyGithubWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  if (!signatureHeader.startsWith("sha256=")) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody, "utf-8").digest("hex");
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * GitHub Webhook Auto-Fix Endpoint.
 * - Rejects oversized payloads (> 512 KB) and enforces rate limiting.
 * - Verifies HMAC-SHA256 signature (`X-Hub-Signature-256`) in constant time.
 * - Uses atomic compare-and-swap on AgentRun status to prevent duplicate webhook runs.
 * - Restricts `@valkyrie` PR comment triggers to trusted repo roles (OWNER/MEMBER/COLLABORATOR).
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, "github-webhook", 30, 60);
  if (limited) return limited;

  const contentLength = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: "Webhook payload exceeds 512 KB limit." }, { status: 413 });
  }

  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody, "utf-8") > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: "Webhook payload exceeds 512 KB limit." }, { status: 413 });
  }

  const signature = request.headers.get("x-hub-signature-256");
  const event = request.headers.get("x-github-event") || "";

  const settings = await loadSettings();
  if (!settings.githubWebhookSecret) {
    return NextResponse.json({ error: "GitHub webhook secret not configured." }, { status: 503 });
  }

  if (!verifyGithubWebhookSignature(rawBody, signature, settings.githubWebhookSecret)) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  // Case 1: GitHub Actions workflow_run failed on a valkyrie/<projectId> branch
  if (event === "workflow_run" && payload.action === "completed") {
    const wfRun = payload.workflow_run as {
      conclusion?: string;
      head_branch?: string;
      name?: string;
      html_url?: string;
    } | undefined;

    if (wfRun?.conclusion === "failure" && wfRun.head_branch?.startsWith("valkyrie/")) {
      const projectId = wfRun.head_branch.slice("valkyrie/".length).trim();
      if (!isValidProjectId(projectId)) {
        return NextResponse.json({ ignored: true, reason: "Invalid project ID in branch name" });
      }

      // Atomic compare-and-swap prevents duplicate webhook deliveries/retries from spawning overlapping runs
      const claimed = await prisma.agentRun.updateMany({
        where: { projectId, status: "ACTIVE" },
        data: { status: "GENERATING" },
      });
      if (claimed.count === 0) {
        return NextResponse.json({ ignored: true, reason: "Unknown project or run already busy" });
      }

      const instruction = `GitHub Actions workflow '${String(wfRun.name || "CI").slice(0, 80)}' failed on branch '${wfRun.head_branch}'. Inspect workspace manifests, imports, types, and unit tests, run quality & security checks, and apply surgical fixes so CI passes cleanly.`;

      try {
        await appendRunLog(
          projectId,
          "GitHub CI Webhook",
          `Received CI failure notification for '${String(wfRun.name || "CI").slice(0, 80)}'. Launching automated surgical fix workflow...`,
          "warning"
        );
        const wf = await start(iterateEnterpriseAppWorkflow, [projectId, instruction, true]);
        return NextResponse.json({ triggered: true, projectId, workflowRunId: wf.runId });
      } catch (err) {
        console.error("[GithubWebhook] Failed to trigger CI fix workflow:", err);
        await prisma.agentRun.updateMany({
          where: { projectId, status: "GENERATING" },
          data: { status: "ACTIVE" },
        });
        return NextResponse.json({ error: "Failed to trigger CI fix workflow." }, { status: 500 });
      }
    }
  }

  // Case 2: PR review comment / issue comment mentioning @valkyrie from trusted repo collaborator
  if (
    (event === "issue_comment" || event === "pull_request_review_comment") &&
    payload.action === "created"
  ) {
    const comment = payload.comment as {
      body?: string;
      author_association?: string;
      user?: { login?: string };
    } | undefined;

    const body = comment?.body?.trim() || "";
    if (!/@valkyrie\b/i.test(body)) {
      return NextResponse.json({ ignored: true, reason: "No @valkyrie mention" });
    }

    const assoc = (comment?.author_association || "").toUpperCase();
    if (!TRUSTED_AUTHOR_ASSOCIATIONS.has(assoc)) {
      return NextResponse.json(
        { ignored: true, reason: `Untrusted commenter association '${assoc || "NONE"}'` },
        { status: 403 }
      );
    }

    const pr = payload.pull_request as { head?: { ref?: string }; html_url?: string } | undefined;
    const issue = payload.issue as { html_url?: string } | undefined;
    let projectId = "";

    if (pr?.head?.ref?.startsWith("valkyrie/")) {
      const candidate = pr.head.ref.slice("valkyrie/".length).trim();
      if (isValidProjectId(candidate)) projectId = candidate;
    } else if (issue?.html_url) {
      const matched = await prisma.project.findFirst({
        where: { prUrl: issue.html_url },
        select: { id: true },
      });
      if (matched) projectId = matched.id;
    }

    if (!projectId) {
      return NextResponse.json({ ignored: true, reason: "Could not resolve Valkyrie project from PR" });
    }

    const claimed = await prisma.agentRun.updateMany({
      where: { projectId, status: "ACTIVE" },
      data: { status: "GENERATING" },
    });
    if (claimed.count === 0) {
      return NextResponse.json({ ignored: true, reason: "Project run not idle" });
    }

    const cleanInstruction = body.replace(/@valkyrie\b/gi, "").trim().slice(0, 4000);
    if (!cleanInstruction) {
      await prisma.agentRun.updateMany({
        where: { projectId, status: "GENERATING" },
        data: { status: "ACTIVE" },
      });
      return NextResponse.json({ ignored: true, reason: "Empty @valkyrie instruction" });
    }

    try {
      await appendRunLog(
        projectId,
        "GitHub PR Webhook",
        `Received @valkyrie PR review instruction from ${comment?.user?.login || "reviewer"} (${assoc}). Launching automated update...`,
        "info"
      );

      const wf = await start(iterateEnterpriseAppWorkflow, [
        projectId,
        `Address this GitHub Pull Request review comment from @${comment?.user?.login || "reviewer"}:\n\n${cleanInstruction}`,
        true,
      ]);
      return NextResponse.json({ triggered: true, projectId, workflowRunId: wf.runId });
    } catch (err) {
      console.error("[GithubWebhook] Failed to trigger PR comment workflow:", err);
      await prisma.agentRun.updateMany({
        where: { projectId, status: "GENERATING" },
        data: { status: "ACTIVE" },
      });
      return NextResponse.json({ error: "Failed to trigger PR update workflow." }, { status: 500 });
    }
  }

  return NextResponse.json({ ignored: true, event });
}
