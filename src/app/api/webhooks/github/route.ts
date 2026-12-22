import crypto from "crypto";
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
import { iterateEnterpriseAppWorkflow } from "@/workflows/iterate-app";
import { appendRunLog } from "@/lib/codegen/workspace-store";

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
 * Listens for:
 *  - `workflow_run` failures on `valkyrie/<projectId>` branches -> auto-fixes CI failure and updates PR.
 *  - `issue_comment` / `pull_request_review_comment` mentioning `@valkyrie` -> applies requested change and updates PR.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  const event = request.headers.get("x-github-event") || "";

  const settings = await loadSettings();
  if (!settings.githubWebhookSecret) {
    return NextResponse.json(
      { error: "GitHub webhook secret not configured." },
      { status: 503 }
    );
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
      const project = await prisma.project.findUnique({
        where: { id: projectId },
        include: { agentRun: true },
      });
      if (!project || !project.agentRun) {
        return NextResponse.json({ ignored: true, reason: "Unknown project" });
      }
      if (project.agentRun.status !== "ACTIVE") {
        return NextResponse.json({ ignored: true, reason: "Run currently busy" });
      }

      const instruction = `GitHub Actions workflow '${wfRun.name || "CI"}' failed on branch '${wfRun.head_branch}' (${wfRun.html_url || ""}). Inspect workspace manifests, imports, types, and unit tests, run quality & security checks, and apply surgical fixes so CI passes cleanly.`;

      await appendRunLog(
        projectId,
        "GitHub CI Webhook",
        `Received CI failure notification for '${wfRun.name || "CI"}'. Launching automated surgical fix workflow...`,
        "warning",
        "GENERATING"
      );
      const wf = await start(iterateEnterpriseAppWorkflow, [projectId, instruction, true]);
      return NextResponse.json({ triggered: true, projectId, workflowRunId: wf.runId });
    }
  }

  // Case 2: PR review comment / issue comment mentioning @valkyrie
  if (
    (event === "issue_comment" || event === "pull_request_review_comment") &&
    payload.action === "created"
  ) {
    const comment = payload.comment as { body?: string; user?: { login?: string } } | undefined;
    const body = comment?.body?.trim() || "";
    if (!/@valkyrie\b/i.test(body)) {
      return NextResponse.json({ ignored: true, reason: "No @valkyrie mention" });
    }

    const pr = payload.pull_request as { head?: { ref?: string }; html_url?: string } | undefined;
    const issue = payload.issue as { html_url?: string } | undefined;
    let projectId = "";

    if (pr?.head?.ref?.startsWith("valkyrie/")) {
      projectId = pr.head.ref.slice("valkyrie/".length).trim();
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

    const run = await prisma.agentRun.findUnique({ where: { projectId } });
    if (!run || run.status !== "ACTIVE") {
      return NextResponse.json({ ignored: true, reason: "Project run not idle" });
    }

    const cleanInstruction = body.replace(/@valkyrie\b/gi, "").trim();
    await appendRunLog(
      projectId,
      "GitHub PR Webhook",
      `Received @valkyrie PR review instruction from ${comment?.user?.login || "reviewer"}. Launching automated update...`,
      "info",
      "GENERATING"
    );

    const wf = await start(iterateEnterpriseAppWorkflow, [
      projectId,
      `Address this GitHub Pull Request review comment from @${comment?.user?.login || "reviewer"}:\n\n${cleanInstruction}`,
      true,
    ]);
    return NextResponse.json({ triggered: true, projectId, workflowRunId: wf.runId });
  }

  return NextResponse.json({ ignored: true, event });
}
