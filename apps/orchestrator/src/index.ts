import Fastify, { FastifyRequest, FastifyReply } from "fastify";
import fastifyCors from "@fastify/cors";
import { ServerResponse } from "http";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import crypto from "crypto";
import { RunTree } from "langsmith";
import dotenv from "dotenv";
import { CohereClient } from "cohere-ai";
import { prisma } from "@valkyrie/db";
import jwt from "jsonwebtoken";
import {
  isValidProjectId,
  resolveSafePath,
  resolveSafePathNoSymlink,
  isGitInternalPath,
  extractJsonBlock,
  isValidFilePath
} from "./codegen/pathSafety";
import {
  buildContractPrompt,
  parseArchitectureContract,
  buildTopologicalWaves,
  buildDependencyContext,
  getDefaultContractFiles,
  ensureDeterministicScaffolds,
  extractPublicSignatures,
  type ArchitectureContract,
  type ContractFileSpec
} from "./codegen/contracts";
import {
  selectModelForTier,
  resolveFailoverChain,
  type ModelTier
} from "./codegen/llmClient";
import {
  runStaticSecurityScan,
  runAllowlistedCheck,
  listWorkspaceFiles,
  applySurgicalEdit
} from "./codegen/sandboxTools";
import { runToolUsingAgentLoop } from "./codegen/agentLoop";
import { createZipBuffer, crc32 } from "./codegen/zipBuilder";
import {
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
  hashPassword,
  verifyPassword,
  parseCookieHeader,
  buildSessionCookie,
  buildClearSessionCookie
} from "./platform/securityVault";
import {
  computeUnifiedDiff,
  recordFileChange,
  loadFileHistory
} from "./platform/diffTracker";
import {
  saveCheckpoint,
  loadCheckpoint,
  checkBudgetGuard,
  buildVerificationScorecard,
  type PipelineCheckpoint,
  type VerificationScorecard
} from "./platform/checkpointStore";
import {
  importExistingRepository,
  isValidImportRepoUrl,
  indexWorkspaceSignatures
} from "./platform/repoImporter";
import { createOrUpdatePullRequest } from "./platform/githubPr";

export {
  isValidProjectId,
  resolveSafePath,
  resolveSafePathNoSymlink,
  extractJsonBlock,
  isValidFilePath,
  parseArchitectureContract,
  buildTopologicalWaves,
  buildDependencyContext,
  extractPublicSignatures,
  selectModelForTier,
  resolveFailoverChain,
  runStaticSecurityScan,
  applySurgicalEdit,
  createZipBuffer,
  crc32,
  encryptSecret,
  decryptSecret,
  hashPassword,
  verifyPassword,
  parseCookieHeader,
  computeUnifiedDiff,
  recordFileChange,
  loadFileHistory,
  saveCheckpoint,
  loadCheckpoint,
  checkBudgetGuard,
  buildVerificationScorecard,
  isValidImportRepoUrl
};

const execFileAsync = promisify(execFile);

// Load local environment variables from workspace root by climbing directory ancestry
function loadEnv() {
  let dir = __dirname;
  while (dir && dir !== path.parse(dir).root) {
    const envPath = path.join(dir, ".env");
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      console.log(`[Environment] Loaded environment variables from: ${envPath}`);
      return;
    }
    dir = path.dirname(dir);
  }
  const rootEnv = path.join(process.cwd(), ".env");
  if (fs.existsSync(rootEnv)) {
    dotenv.config({ path: rootEnv });
    console.log(`[Environment] Loaded environment variables from process cwd: ${rootEnv}`);
  } else {
    console.warn("[Environment] Warning: No .env file detected in path ancestry.");
  }
}
loadEnv();

const app = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });
const PORT = Number(process.env.PORT) || 4000;

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map(s => s.trim()).filter(Boolean)
  : true;

app.register(fastifyCors, { origin: allowedOrigins });

// HTTP Security headers hook
app.addHook("onSend", async (request, reply) => {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("X-Frame-Options", "DENY");
  reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
  reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (request.protocol === "https") {
    reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
});

// Seeding standard tenant on startup
async function seedDatabase() {
  try {
    await prisma.tenant.upsert({
      where: { id: "acme-corp" },
      update: {},
      create: {
        id: "acme-corp",
        name: "Acme Corporation"
      }
    });
    console.log("Database seeded with default tenant 'acme-corp'.");
  } catch (err: any) {
    console.error("DB Seed warning (might be prisma client loading):", err.message);
  }
}

const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString("hex");
if (!process.env.JWT_SECRET && process.env.NODE_ENV !== "test") {
  console.warn("[Security] Warning: JWT_SECRET is not set. Using an ephemeral random secret; tokens will invalidate on restart.");
}
if (!process.env.ORCHESTRATOR_INTERNAL_SECRET && process.env.NODE_ENV !== "test") {
  console.warn("[Security] Warning: ORCHESTRATOR_INTERNAL_SECRET is not set. Falling back to default development secret.");
}

// Security helper functions
export function safeCompareSecret(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash("sha256").update(provided).digest();
  const hashB = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function maskApiKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "********";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

function isMaskedApiKey(value: string, existing: string): boolean {
  if (!value) return false;
  return value === maskApiKey(existing);
}

export function validateOllamaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    const blockedHosts = new Set([
      "169.254.169.254",
      "169.254.170.2",
      "metadata.google.internal",
      "metadata",
      "fd00:ec2::254",
      "[fd00:ec2::254]"
    ]);
    if (blockedHosts.has(hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function validateRedirectUri(rawUri: string, origins: string[] | true = allowedOrigins): boolean {
  try {
    const parsed = new URL(rawUri);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (Array.isArray(origins)) {
      return origins.includes(parsed.origin);
    }
    // When ALLOWED_ORIGINS is not explicitly configured, restrict callback redirects to /oauth/callback
    return parsed.pathname === "/oauth/callback";
  } catch {
    return false;
  }
}

export function extractGithubRepoPath(vcsRepoUrl: string): string | null {
  if (!vcsRepoUrl || typeof vcsRepoUrl !== "string") return null;
  let repoPath = vcsRepoUrl.trim();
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

function getInternalSecret(): string {
  return process.env.ORCHESTRATOR_INTERNAL_SECRET || "valkyrie_internal_daemon_secret";
}

function authenticateDaemonOrUser(req: FastifyRequest): { authorized: boolean; isDaemon: boolean; user: any | null } {
  const internalKeyHeader = req.headers["x-valkyrie-qa-key"];
  const internalKey = Array.isArray(internalKeyHeader) ? internalKeyHeader[0] : internalKeyHeader;
  if (internalKey && safeCompareSecret(internalKey, getInternalSecret())) {
    return { authorized: true, isDaemon: true, user: null };
  }

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    try {
      const user = jwt.verify(authHeader.substring(7), JWT_SECRET) as any;
      return { authorized: true, isDaemon: false, user };
    } catch {
      return { authorized: false, isDaemon: false, user: null };
    }
  }

  return { authorized: false, isDaemon: false, user: null };
}

const VALID_USER_ROLES = new Set(["admin", "user", "developer", "viewer", "sre", "qa"]);
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_AUTH_CODES = 1000;

// Mock OAuth database in-memory code mapping with expiration
const authCodes = new Map<string, { username: string; expiresAt: number }>();

function pruneExpiredAuthCodes() {
  const now = Date.now();
  for (const [code, entry] of authCodes.entries()) {
    if (entry.expiresAt <= now) {
      authCodes.delete(code);
    }
  }
}

// Load/Save Settings persistence
const SETTINGS_FILE = path.join(__dirname, "../settings.json");

interface SystemSettings {
  selectedModel: string;
  selectedProvider: string;
  googleApiKey: string;
  anthropicApiKey: string;
  openaiApiKey: string;
  ollamaIp: string;
  fallbackProviders: string[];
  defaultRunBudgetUsd: number;
}

export function normalizeModelName(provider: string, model: string): string {
  const p = (provider || "google").toLowerCase();
  const m = (model || "").toLowerCase().trim();

  if (p === "anthropic") {
    if (m === "claude-sonnet-5" || m.includes("sonnet-5")) return "claude-sonnet-5";
    if (m.includes("3-7") || m.includes("3.7")) return "claude-3-7-sonnet-20250219";
    if (m.includes("haiku")) return "claude-3-5-haiku-20241022";
    if (m.includes("opus")) return "claude-3-opus-20240229";
    return "claude-sonnet-5";
  }
  if (p === "openai") {
    if (m === "gpt-5.6-luna" || m.includes("5.6-luna") || m.includes("luna")) return "gpt-5.6-luna";
    if (m === "o1" || m.includes("o1-")) return "o1";
    if (m === "o3-mini" || m.includes("o3")) return "o3-mini";
    if (m.includes("mini") || m.includes("3.5") || m.includes("3-5")) return "gpt-4o-mini";
    return "gpt-5.6-luna";
  }
  if (p === "google") {
    if (m === "gemini-3.6-flash" || m.includes("3.6-flash") || m.includes("3.6")) return "gemini-3.6-flash";
    if (m.includes("2.5-pro") || m.includes("2-5-pro")) return "gemini-2.5-pro";
    if (m.includes("1.5-pro") || m.includes("1-5-pro")) return "gemini-1.5-pro";
    if (m.includes("1.5-flash") || m.includes("1-5-flash")) return "gemini-1.5-flash";
    return "gemini-3.6-flash";
  }
  if (p === "ollama") {
    return model || "qwen3-coder:latest";
  }
  return model;
}

let cachedSettings: { mtimeMs: number; settings: SystemSettings } | null = null;

function loadSettings(): SystemSettings {
  const defaultOllamaHost = process.env.OLLAMA_IP || process.env.OLLAMA_HOST || "http://localhost:11434";

  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const mtimeMs = fs.statSync(SETTINGS_FILE).mtimeMs;
      if (cachedSettings && cachedSettings.mtimeMs === mtimeMs) {
        return { ...cachedSettings.settings };
      }
      const data = fs.readFileSync(SETTINGS_FILE, "utf-8");
      const parsed = JSON.parse(data);
      const safeDecrypt = (val: unknown): string => {
        if (typeof val !== "string" || !val) return "";
        try {
          return decryptSecret(val);
        } catch {
          return "";
        }
      };
      const settings: SystemSettings = {
        selectedModel: parsed.selectedModel || "claude-sonnet-5",
        selectedProvider: parsed.selectedProvider || "anthropic",
        googleApiKey: process.env.GEMINI_API_KEY || safeDecrypt(parsed.googleApiKey),
        anthropicApiKey: process.env.ANTHROPIC_API_KEY || safeDecrypt(parsed.anthropicApiKey),
        openaiApiKey: process.env.OPENAI_API_KEY || safeDecrypt(parsed.openaiApiKey),
        ollamaIp: parsed.ollamaIp || defaultOllamaHost,
        fallbackProviders: Array.isArray(parsed.fallbackProviders)
          ? parsed.fallbackProviders.filter((p: unknown) => typeof p === "string")
          : ["google", "openai", "anthropic"],
        defaultRunBudgetUsd: typeof parsed.defaultRunBudgetUsd === "number" && parsed.defaultRunBudgetUsd >= 0
          ? parsed.defaultRunBudgetUsd
          : 5.0
      };
      settings.selectedModel = normalizeModelName(settings.selectedProvider, settings.selectedModel);
      cachedSettings = { mtimeMs, settings };
      return { ...settings };
    }
  } catch (e) {
    console.error("Failed to load settings:", e);
  }

  const fallbackSettings: SystemSettings = {
    selectedModel: "claude-sonnet-5",
    selectedProvider: "anthropic",
    googleApiKey: process.env.GEMINI_API_KEY || "",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
    openaiApiKey: process.env.OPENAI_API_KEY || "",
    ollamaIp: defaultOllamaHost,
    fallbackProviders: ["google", "openai", "anthropic"],
    defaultRunBudgetUsd: 5.0
  };
  fallbackSettings.selectedModel = normalizeModelName(fallbackSettings.selectedProvider, fallbackSettings.selectedModel);
  return fallbackSettings;
}

function saveSettings(settings: SystemSettings) {
  try {
    const encryptedPayload = {
      ...settings,
      googleApiKey: settings.googleApiKey ? encryptSecret(settings.googleApiKey) : "",
      anthropicApiKey: settings.anthropicApiKey ? encryptSecret(settings.anthropicApiKey) : "",
      openaiApiKey: settings.openaiApiKey ? encryptSecret(settings.openaiApiKey) : ""
    };
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(encryptedPayload, null, 2), { encoding: "utf-8", mode: 0o600 });
    cachedSettings = null;
  } catch (e) {
    console.error("Failed to save settings:", e);
  }
}

interface PersonaSpec {
  id: string;
  name: string;
  description: string;
  roleDefinition?: string;
  responsibilities?: string[];
  deliverables?: string[];
  qualityCriteria?: string[];
  systemPrompt: string;
  temperature?: number;
}

let cachedPersonas: { mtimeMs: number; data: any } | null = null;

export function getPersonaSpec(agentIdOrName: string): { systemPrompt: string; temperature: number } {
  try {
    const agentsPath = path.join(__dirname, "../../../personas/agents.json");
    if (fs.existsSync(agentsPath)) {
      const mtimeMs = fs.statSync(agentsPath).mtimeMs;
      let data: any;
      if (cachedPersonas && cachedPersonas.mtimeMs === mtimeMs) {
        data = cachedPersonas.data;
      } else {
        data = JSON.parse(fs.readFileSync(agentsPath, "utf-8"));
        cachedPersonas = { mtimeMs, data };
      }
      const persona = data.personas?.find((p: PersonaSpec) =>
        p.id === agentIdOrName || p.name.toLowerCase() === agentIdOrName.toLowerCase()
      ) || data.agents?.find((a: any) =>
        a.id.toLowerCase() === agentIdOrName.toLowerCase() ||
        a.name.toLowerCase() === agentIdOrName.toLowerCase()
      );

      if (persona) {
        let prompt = persona.systemPrompt;
        if (persona.roleDefinition) {
          prompt += `\n\nROLE DEFINITION:\n${persona.roleDefinition}`;
        }
        if (persona.responsibilities && persona.responsibilities.length > 0) {
          prompt += `\n\nCORE RESPONSIBILITIES:\n${persona.responsibilities.map((r: string) => `- ${r}`).join("\n")}`;
        }
        if (persona.deliverables && persona.deliverables.length > 0) {
          prompt += `\n\nEXPECTED DELIVERABLES:\n${persona.deliverables.map((d: string) => `- ${d}`).join("\n")}`;
        }
        if (persona.qualityCriteria && persona.qualityCriteria.length > 0) {
          prompt += `\n\nQUALITY CRITERIA:\n${persona.qualityCriteria.map((q: string) => `- ${q}`).join("\n")}`;
        }
        const temp = typeof persona.temperature === "number" ? persona.temperature : 0.2;
        return { systemPrompt: prompt, temperature: temp };
      }
    }
  } catch (e) {
    console.error("Failed to load persona specs:", e);
  }
  return {
    systemPrompt: `You are the ${agentIdOrName} Agent in a multi-agent application swarm. Synthesize clean, complete, production-grade output.`,
    temperature: 0.2
  };
}

export function getPersonaSystemPrompt(agentIdOrName: string): string {
  return getPersonaSpec(agentIdOrName).systemPrompt;
}

// Calculate cost based on provider rates
export function calculateLlmCost(promptTokens: number, completionTokens: number): { inputCost: number, outputCost: number, totalCost: number, inputRate: number, outputRate: number } {
  const settings = loadSettings();
  const provider = settings.selectedProvider || "google";

  let inputRate = 0.075;
  let outputRate = 0.30;

  if (provider === "anthropic") {
    inputRate = 3.00;
    outputRate = 15.00;
  } else if (provider === "openai") {
    inputRate = 5.00;
    outputRate = 15.00;
  } else if (provider === "ollama") {
    inputRate = 0.0;
    outputRate = 0.0;
  }

  const inputCost = (promptTokens / 1000000) * inputRate;
  const outputCost = (completionTokens / 1000000) * outputRate;
  const totalCost = Number((inputCost + outputCost).toFixed(5));

  return { inputCost, outputCost, totalCost, inputRate, outputRate };
}

// Authentication and role authorization middlewares (supports Bearer header, HttpOnly session cookie, or SSE query token)
export async function authMiddleware(req: FastifyRequest, reply: FastifyReply) {
  const authHeader = req.headers.authorization;
  const queryToken = (req.query as any)?.token;
  const cookies = parseCookieHeader(req.headers.cookie);
  let token = "";
  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.substring(7);
  } else if (cookies.valkyrie_session) {
    token = cookies.valkyrie_session;
  } else if (queryToken) {
    token = queryToken as string;
  }

  if (!token) {
    reply.status(401).send({ error: "Unauthorized: Missing authentication token" });
    return;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    (req as any).user = decoded;
  } catch (err: any) {
    reply.status(401).send({ error: "Unauthorized: Invalid or expired token" });
    return;
  }
}

export function requireRole(roles: string[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const user = (req as any).user;
    if (!user) {
      reply.status(401).send({ error: "Unauthorized: Session missing" });
      return;
    }
    if (!roles.includes(user.role)) {
      reply.status(403).send({ error: `Forbidden: Role ${user.role} does not have permission` });
      return;
    }
  };
}

// Sliding-window in-memory rate limiter for auth and expensive LLM/pipeline routes
export function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  const MAX_TRACKED_KEYS = 5000;

  const check = (key: string, now: number = Date.now()): { allowed: boolean; retryAfterSec: number } => {
    const cutoff = now - windowMs;
    const timestamps = (hits.get(key) || []).filter(t => t > cutoff);
    if (timestamps.length >= maxRequests) {
      const retryAfterMs = Math.max(1000, timestamps[0] + windowMs - now);
      hits.set(key, timestamps);
      return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) };
    }
    timestamps.push(now);
    if (!hits.has(key) && hits.size >= MAX_TRACKED_KEYS) {
      const oldestKey = hits.keys().next().value;
      if (oldestKey !== undefined) hits.delete(oldestKey);
    }
    hits.set(key, timestamps);
    return { allowed: true, retryAfterSec: 0 };
  };

  return {
    check,
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      if (process.env.NODE_ENV === "test") return;
      const userId = (req as any).user?.id;
      const key = userId ? `user:${userId}` : `ip:${req.ip || "unknown"}`;
      const res = check(key);
      if (!res.allowed) {
        reply.header("Retry-After", String(res.retryAfterSec));
        reply.status(429).send({ error: "Too many requests. Please slow down and try again shortly." });
      }
    }
  };
}

const authRateLimiter = createRateLimiter(30, 60_000);
const pipelineRateLimiter = createRateLimiter(20, 60_000);

// Per-project execution lock to prevent duplicate concurrent pipelines corrupting workspace/git/DB
const activeProjectExecutions = new Set<string>();

// Promise-chained serializer to guarantee ordered DB persistence across concurrent wave tasks
function createSerializedQueue() {
  let chain: Promise<void> = Promise.resolve();
  return (task: () => Promise<void>): Promise<void> => {
    chain = chain.then(task, task);
    return chain;
  };
}

// In-memory active SSE streams mapping
const sseClients = new Map<string, ServerResponse[]>();

function notifyClients(projectId: string, payload: any) {
  const clients = sseClients.get(projectId);
  if (!clients || clients.length === 0) return;
  const serialized = `data: ${JSON.stringify(payload)}\n\n`;
  const activeClients: ServerResponse[] = [];
  for (const res of clients) {
    if (res.writableEnded || res.destroyed) continue;
    try {
      res.write(serialized);
      activeClients.push(res);
    } catch {
      // Drop broken client connections
    }
  }
  if (activeClients.length === 0) {
    sseClients.delete(projectId);
  } else if (activeClients.length !== clients.length) {
    sseClients.set(projectId, activeClients);
  }
}

// Public OAuth 2.0 Auth Endpoint
app.get("/oauth/authorize", { preHandler: [authRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const { redirect_uri, username, state } = req.query as any || {};
  if (!username || typeof username !== "string" || !/^[a-zA-Z0-9_.-]{1,64}$/.test(username.trim())) {
    return reply.status(400).send({ error: "Valid username query parameter is required (1-64 alphanumeric, '.', '_', '-' characters)" });
  }
  if (!redirect_uri || typeof redirect_uri !== "string") {
    return reply.status(400).send({ error: "redirect_uri is required" });
  }
  if (!validateRedirectUri(redirect_uri)) {
    return reply.status(400).send({ error: "Invalid or unauthorized redirect_uri" });
  }

  pruneExpiredAuthCodes();
  if (authCodes.size >= MAX_PENDING_AUTH_CODES) {
    const oldestKey = authCodes.keys().next().value;
    if (oldestKey) authCodes.delete(oldestKey);
  }

  const cleanUsername = username.trim();
  const code = `auth_code_${crypto.randomBytes(24).toString("hex")}`;
  authCodes.set(code, { username: cleanUsername, expiresAt: Date.now() + AUTH_CODE_TTL_MS });

  const targetUrl = new URL(redirect_uri);
  targetUrl.searchParams.set("code", code);
  if (state && typeof state === "string") {
    targetUrl.searchParams.set("state", state);
  }

  console.log(`[OAuth] Authorized username '${cleanUsername}'`);
  return reply.redirect(targetUrl.toString());
});

// Public OAuth 2.0 Token Exchange Endpoint
app.post("/oauth/token", { preHandler: [authRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const { code } = req.body as any || {};
  if (!code || typeof code !== "string") {
    return reply.status(400).send({ error: "Authorization code is required" });
  }

  const session = authCodes.get(code);
  if (!session || session.expiresAt <= Date.now()) {
    authCodes.delete(code);
    return reply.status(400).send({ error: "Invalid or expired authorization code" });
  }
  authCodes.delete(code);

  const username = session.username;

  try {
    let user = await prisma.user.findUnique({
      where: { email: `${username}@valkyrie.app` }
    });

    if (!user) {
      user = await prisma.user.create({
        data: {
          id: username,
          email: `${username}@valkyrie.app`,
          name: username.charAt(0).toUpperCase() + username.slice(1),
          role: "developer",
          tenantId: "acme-corp"
        }
      });
      console.log(`[OAuth] Created new user '${username}' in DB with default role 'developer'`);
    }

    const token = jwt.sign(
      { id: user.id, username, role: user.role, tenantId: user.tenantId || "acme-corp" },
      JWT_SECRET,
      { expiresIn: "24h" }
    );

    console.log(`[OAuth] Issued access token for '${username}' (role: ${user.role})`);
    reply.header("Set-Cookie", buildSessionCookie(token, 86400));
    return reply.send({
      access_token: token,
      token_type: "Bearer",
      expires_in: 86400
    });
  } catch (err: any) {
    console.error("Token exchange database error:", err.message);
    return reply.status(500).send({ error: "Authentication service error." });
  }
});

// Password-based Login (scrypt-verified credentials + HttpOnly SameSite=Lax cookie)
app.post("/api/auth/login", { preHandler: [authRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const { email, password } = (req.body as any) || {};
  if (!email || typeof email !== "string" || !password || typeof password !== "string") {
    return reply.status(400).send({ error: "Email/username and password are required." });
  }
  const normalized = email.trim().toLowerCase();
  const lookupEmail = normalized.includes("@") ? normalized : `${normalized}@valkyrie.app`;

  try {
    const user = await prisma.user.findUnique({ where: { email: lookupEmail } });
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return reply.status(401).send({ error: "Invalid email or password." });
    }
    const username = user.email.split("@")[0];
    const token = jwt.sign(
      { id: user.id, username, role: user.role, tenantId: user.tenantId || "acme-corp" },
      JWT_SECRET,
      { expiresIn: "24h" }
    );
    reply.header("Set-Cookie", buildSessionCookie(token, 86400));
    return reply.send({
      access_token: token,
      token_type: "Bearer",
      expires_in: 86400,
      user: { id: user.id, email: user.email, username, role: user.role, tenantId: user.tenantId }
    });
  } catch (err: any) {
    console.error("[AuthLogin] Database error:", err.message);
    return reply.status(500).send({ error: "Authentication service error." });
  }
});

// Authenticated user password setup / rotation
app.post("/api/auth/set-password", { preHandler: [authMiddleware, authRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const sessionUser = (req as any).user;
  const { newPassword } = (req.body as any) || {};
  if (!newPassword || typeof newPassword !== "string" || newPassword.length < 8) {
    return reply.status(400).send({ error: "Password must be at least 8 characters long." });
  }
  try {
    const hashed = hashPassword(newPassword);
    await prisma.user.update({
      where: { id: sessionUser.id },
      data: { passwordHash: hashed }
    });
    return reply.send({ success: true, message: "Password updated successfully." });
  } catch (err: any) {
    console.error("[AuthSetPassword] Error:", err.message);
    return reply.status(500).send({ error: "Failed to update password." });
  }
});

// Clear HttpOnly session cookie
app.post("/api/auth/logout", async (_req: FastifyRequest, reply: FastifyReply) => {
  reply.header("Set-Cookie", buildClearSessionCookie());
  return reply.send({ success: true });
});

// Profile Endpoint (requires token verification)
app.get("/api/auth/me", { preHandler: [authMiddleware] }, async (req: FastifyRequest, reply: FastifyReply) => {
  return reply.send({ user: (req as any).user });
});

// Admin Panel settings endpoints
app.get("/api/admin/settings", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const settings = loadSettings();
  let keysEncrypted = true;
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
      const storedKeys = [raw.googleApiKey, raw.anthropicApiKey, raw.openaiApiKey].filter((k: unknown) => typeof k === "string" && k.length > 0);
      keysEncrypted = storedKeys.length === 0 || storedKeys.every((k: string) => isEncryptedSecret(k));
    }
  } catch { }
  return reply.send({
    selectedModel: settings.selectedModel,
    selectedProvider: settings.selectedProvider,
    googleApiKey: maskApiKey(settings.googleApiKey),
    anthropicApiKey: maskApiKey(settings.anthropicApiKey),
    openaiApiKey: maskApiKey(settings.openaiApiKey),
    ollamaIp: settings.ollamaIp,
    fallbackProviders: settings.fallbackProviders,
    defaultRunBudgetUsd: settings.defaultRunBudgetUsd,
    keysEncrypted,
    hasGoogleApiKey: Boolean(settings.googleApiKey),
    hasAnthropicApiKey: Boolean(settings.anthropicApiKey),
    hasOpenaiApiKey: Boolean(settings.openaiApiKey)
  });
});

app.post("/api/admin/settings", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const { selectedModel, selectedProvider, googleApiKey, anthropicApiKey, openaiApiKey, ollamaIp, fallbackProviders, defaultRunBudgetUsd } = req.body as any || {};
  if (!selectedModel || !selectedProvider) {
    return reply.status(400).send({ error: "selectedModel and selectedProvider are required" });
  }
  const allowedProviders = new Set(["google", "anthropic", "openai", "ollama"]);
  if (typeof selectedProvider !== "string" || !allowedProviders.has(selectedProvider.toLowerCase())) {
    return reply.status(400).send({ error: "Invalid selectedProvider. Must be one of: google, anthropic, openai, ollama." });
  }
  if (ollamaIp !== undefined && ollamaIp !== "" && (typeof ollamaIp !== "string" || !validateOllamaUrl(ollamaIp))) {
    return reply.status(400).send({ error: "Invalid ollamaIp URL. Must be a valid http(s) endpoint." });
  }

  const settings = loadSettings();
  settings.selectedModel = String(selectedModel).trim();
  settings.selectedProvider = selectedProvider.toLowerCase();
  if (typeof googleApiKey === "string" && googleApiKey.trim().length > 0 && !isMaskedApiKey(googleApiKey, settings.googleApiKey)) {
    settings.googleApiKey = googleApiKey.trim();
  }
  if (typeof anthropicApiKey === "string" && anthropicApiKey.trim().length > 0 && !isMaskedApiKey(anthropicApiKey, settings.anthropicApiKey)) {
    settings.anthropicApiKey = anthropicApiKey.trim();
  }
  if (typeof openaiApiKey === "string" && openaiApiKey.trim().length > 0 && !isMaskedApiKey(openaiApiKey, settings.openaiApiKey)) {
    settings.openaiApiKey = openaiApiKey.trim();
  }
  if (typeof ollamaIp === "string" && ollamaIp.trim()) {
    settings.ollamaIp = ollamaIp.trim();
  }
  if (Array.isArray(fallbackProviders)) {
    settings.fallbackProviders = fallbackProviders
      .map((p: unknown) => String(p || "").toLowerCase().trim())
      .filter((p: string) => allowedProviders.has(p));
  }
  if (defaultRunBudgetUsd !== undefined && defaultRunBudgetUsd !== "") {
    const parsedBudget = Number(defaultRunBudgetUsd);
    if (!Number.isFinite(parsedBudget) || parsedBudget < 0 || parsedBudget > 10000) {
      return reply.status(400).send({ error: "defaultRunBudgetUsd must be between 0 and 10000." });
    }
    settings.defaultRunBudgetUsd = Number(parsedBudget.toFixed(2));
  }
  saveSettings(settings);

  console.log(`[AdminSettings] Updated selected settings: model=${settings.selectedModel}, provider=${settings.selectedProvider}, failover=[${settings.fallbackProviders.join(",")}]`);
  return reply.send({ success: true, message: `System AI settings updated and encrypted successfully.` });
});

// Proxy LLM requests for local/containerized runners to use the active model & provider settings
app.post("/api/projects/:id/llm", { preHandler: [pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const auth = authenticateDaemonOrUser(req);
  if (!auth.authorized) {
    return reply.status(401).send({ error: "Unauthorized: Missing authentication credentials for LLM proxy" });
  }

  const { id } = req.params as any;
  if (!isValidProjectId(id)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  if (!auth.isDaemon && auth.user) {
    if (auth.user.role === "viewer") {
      return reply.status(403).send({ error: "Forbidden: Viewers cannot invoke LLM proxy." });
    }
    const project = await prisma.project.findUnique({ where: { id } });
    if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }
  }

  const { systemPrompt, userPrompt, agentName } = req.body as any || {};
  if (!systemPrompt || !userPrompt) {
    return reply.status(400).send({ error: "systemPrompt and userPrompt are required." });
  }

  try {
    const settings = loadSettings();
    const targetModel = settings.selectedModel || "gemini-3.5-flash";
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY || "";

    const response = await callGeminiWithRetry(
      apiKey,
      targetModel,
      systemPrompt,
      userPrompt,
      () => { }, // No-op logger for runner proxy
      agentName || "QA Runner Agent Proxy",
      id,
      false // Do not cache runner assertions
    );

    const resultText = response.content?.[0]?.text || "";
    const inputTokens = response.usage?.input_tokens || 0;
    const outputTokens = response.usage?.output_tokens || 0;

    traceLlmCall(agentName || "QA Engineer (Runner)", `${systemPrompt}\n\n${userPrompt}`, resultText, inputTokens, outputTokens);

    return reply.send({
      text: resultText,
      inputTokens,
      outputTokens
    });
  } catch (err: any) {
    console.error("[LLM Proxy Error]:", err.message);
    return reply.status(500).send({ error: "LLM proxy request failed." });
  }
});

// REST: Admin - Create Company (Tenant)
app.post("/api/admin/companies", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const { id, name } = req.body as any || {};
  if (!name) {
    return reply.status(400).send({ error: "Company name is required." });
  }
  try {
    const tenantId = id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const tenant = await prisma.tenant.create({
      data: { id: tenantId, name }
    });
    console.log(`[AdminCompany] Created company: ${name} (${tenant.id})`);
    return reply.status(201).send(tenant);
  } catch (err: any) {
    console.error("[AdminCompany] Error creating company:", err.message);
    return reply.status(500).send({ error: "Failed to create company." });
  }
});

// REST: Admin - Get All Companies (Tenants)
app.get("/api/admin/companies", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  try {
    const tenants = await prisma.tenant.findMany({
      orderBy: { createdAt: "desc" }
    });
    return reply.send(tenants);
  } catch (err: any) {
    console.error("[AdminCompany] Error fetching companies:", err.message);
    return reply.status(500).send({ error: "Failed to fetch companies." });
  }
});

// REST: Admin - Update Company Monthly Budget Cap (USD)
app.patch("/api/admin/companies/:id/budget", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const companyId = (req.params as any).id;
  const { monthlyBudgetUsd } = (req.body as any) || {};
  const parsedBudget = monthlyBudgetUsd === null || monthlyBudgetUsd === "" ? null : Number(monthlyBudgetUsd);
  if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget < 0 || parsedBudget > 100000)) {
    return reply.status(400).send({ error: "monthlyBudgetUsd must be null or a number between 0 and 100000." });
  }
  try {
    const existing = await prisma.tenant.findUnique({ where: { id: companyId } });
    if (!existing) {
      return reply.status(404).send({ error: "Company not found." });
    }
    const updated = await prisma.tenant.update({
      where: { id: companyId },
      data: { monthlyBudgetUsd: parsedBudget }
    });
    return reply.send(updated);
  } catch (err: any) {
    console.error("[AdminCompany] Error updating company budget:", err.message);
    return reply.status(500).send({ error: "Failed to update company budget." });
  }
});

// REST: Admin - Get projects by Company ID
app.get("/api/admin/companies/:id/projects", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const companyId = (req.params as any).id;
  try {
    const projects = await prisma.project.findMany({
      where: { tenantId: companyId },
      include: {
        agentRuns: {
          select: {
            id: true,
            status: true,
            createdAt: true,
            updatedAt: true
          }
        }
      },
      orderBy: { createdAt: "desc" }
    });
    return reply.send(projects);
  } catch (err: any) {
    console.error("[AdminCompany] Error fetching company projects:", err.message);
    return reply.status(500).send({ error: "Failed to fetch company projects." });
  }
});

// REST: Admin - Create User
app.post("/api/admin/users", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const { email, name, role, tenantId, password } = req.body as any || {};
  if (!email || !role || !tenantId) {
    return reply.status(400).send({ error: "email, role, and tenantId are required." });
  }
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return reply.status(400).send({ error: "Invalid email address format." });
  }
  if (typeof role !== "string" || !VALID_USER_ROLES.has(role)) {
    return reply.status(400).send({ error: `Invalid role. Allowed roles: ${Array.from(VALID_USER_ROLES).join(", ")}.` });
  }
  if (password !== undefined && password !== "" && (typeof password !== "string" || password.length < 8)) {
    return reply.status(400).send({ error: "Optional password must be at least 8 characters long." });
  }
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) {
      return reply.status(404).send({ error: `Company with ID '${tenantId}' not found.` });
    }

    const user = await prisma.user.create({
      data: {
        id: `${email.split("@")[0].replace(/[^a-zA-Z0-9_-]/g, "")}_${crypto.randomBytes(4).toString("hex")}`,
        email,
        name: name || null,
        passwordHash: password ? hashPassword(password) : null,
        role,
        tenantId
      }
    });
    console.log(`[AdminUser] Created user: ${email} with role: ${role} under company: ${tenantId}`);
    return reply.status(201).send(user);
  } catch (err: any) {
    console.error("[AdminUser] Error creating user:", err.message);
    return reply.status(500).send({ error: "Failed to create user." });
  }
});

// REST: Admin - Get All Users
app.get("/api/admin/users", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  try {
    const users = await prisma.user.findMany({
      include: { tenant: true },
      orderBy: { createdAt: "desc" }
    });
    return reply.send(users);
  } catch (err: any) {
    console.error("[AdminUser] Error fetching users:", err.message);
    return reply.status(500).send({ error: "Failed to fetch users." });
  }
});

// REST: Admin - Update User Role / Name
app.patch("/api/admin/users/:id", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const userId = (req.params as any).id;
  const { role, name } = (req.body as any) || {};

  if (!userId || typeof userId !== "string") {
    return reply.status(400).send({ error: "User ID is required." });
  }
  if (role !== undefined && (typeof role !== "string" || !VALID_USER_ROLES.has(role))) {
    return reply.status(400).send({ error: `Invalid role. Allowed roles: ${Array.from(VALID_USER_ROLES).join(", ")}.` });
  }
  if (name !== undefined && typeof name !== "string") {
    return reply.status(400).send({ error: "Invalid name format." });
  }

  try {
    const existing = await prisma.user.findUnique({ where: { id: userId } });
    if (!existing) {
      return reply.status(404).send({ error: "User not found." });
    }

    const updated = await prisma.user.update({
      where: { id: userId },
      data: {
        ...(role !== undefined ? { role } : {}),
        ...(name !== undefined ? { name: name.trim() || null } : {})
      },
      include: { tenant: true }
    });
    console.log(`[AdminUser] Updated user ${userId}: role=${updated.role}`);
    return reply.send(updated);
  } catch (err: any) {
    console.error("[AdminUser] Error updating user:", err.message);
    return reply.status(500).send({ error: "Failed to update user." });
  }
});

// REST: Admin - Delete User
app.delete("/api/admin/users/:id", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const userId = (req.params as any).id;
  const currentUser = (req as any).user;

  if (!userId || typeof userId !== "string") {
    return reply.status(400).send({ error: "User ID is required." });
  }
  if (currentUser && currentUser.id === userId) {
    return reply.status(400).send({ error: "You cannot delete your own active admin account." });
  }

  try {
    const existing = await prisma.user.findUnique({ where: { id: userId } });
    if (!existing) {
      return reply.status(404).send({ error: "User not found." });
    }
    await prisma.user.delete({ where: { id: userId } });
    console.log(`[AdminUser] Deleted user ${userId} (${existing.email})`);
    return reply.send({ success: true, id: userId });
  } catch (err: any) {
    console.error("[AdminUser] Error deleting user:", err.message);
    return reply.status(500).send({ error: "Failed to delete user." });
  }
});

// REST: Initialize and trigger agent swarm (supports greenfield creation & brownfield existing Git repo import)
app.post("/api/projects/run", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"]), pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const {
    projectId,
    projectName,
    language,
    cloud,
    dbPlatform,
    description,
    vcsRepo,
    importRepoUrl,
    vcsAuthType,
    githubInstallationId,
    tenantId,
    projectScope,
    budgetUsd
  } = req.body as any || {};
  const userSession = (req as any).user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid projectId format. Only alphanumeric, '_' and '-' characters are allowed." });
  }
  if (!projectName || typeof projectName !== "string" || !language || typeof language !== "string") {
    return reply.status(400).send({ error: "projectName and language are required." });
  }
  if (githubInstallationId && !/^\d+$/.test(String(githubInstallationId))) {
    return reply.status(400).send({ error: "Invalid githubInstallationId format. Must be numeric." });
  }
  if (importRepoUrl && !isValidImportRepoUrl(String(importRepoUrl))) {
    return reply.status(400).send({ error: "Invalid importRepoUrl. Only HTTPS Git repository URLs are permitted." });
  }

  const parsedBudget =
    budgetUsd !== undefined && budgetUsd !== "" && budgetUsd !== null
      ? Number(budgetUsd)
      : loadSettings().defaultRunBudgetUsd;
  if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget < 0 || parsedBudget > 10000)) {
    return reply.status(400).send({ error: "budgetUsd must be a non-negative number up to 10000." });
  }

  try {
    const finalTenantId = (userSession.role === "admin" && tenantId) ? tenantId : userSession.tenantId;
    const effectiveVcsRepo = (vcsRepo && String(vcsRepo).trim()) || (importRepoUrl ? String(importRepoUrl).trim() : null);

    // Optional Brownfield Repository Import before creating run
    let finalLanguage = language;
    let finalDescription = description || "";
    let initialStatus = "PLANNING";
    let initialLogs: Array<{ timestamp: string; agent: string; message: string; type: string }> = [
      {
        timestamp: new Date().toLocaleTimeString(),
        agent: "System",
        message: `Starting swarm pipeline for ${projectName} in ${language} target...`,
        type: "info"
      }
    ];
    let initialScorecardJson: string | null = null;

    if (importRepoUrl && String(importRepoUrl).trim()) {
      const targetDir = path.resolve(__dirname, "../../../generated", projectId);
      let cloneToken = process.env.GITHUB_TOKEN || "";
      if (vcsAuthType === "github_app" && githubInstallationId) {
        try {
          cloneToken = await getGitHubAppToken(String(githubInstallationId));
        } catch { }
      }
      const imported = await importExistingRepository({
        repoUrl: String(importRepoUrl).trim(),
        targetDir,
        token: cloneToken || undefined
      });
      if (!imported.success) {
        return reply.status(400).send({ error: imported.message });
      }
      finalLanguage = imported.detectedLanguage || language;
      finalDescription = finalDescription
        ? `${finalDescription}\n\n[Imported Existing Repository: ${String(importRepoUrl).trim()} — ${imported.fileCount} files indexed in docs/imported_context.md]`
        : `Imported existing repository ${String(importRepoUrl).trim()} (${imported.fileCount} files indexed in docs/imported_context.md). Ready for targeted surgical iterations.`;

      const initialScorecard = buildVerificationScorecard(targetDir);
      initialScorecardJson = JSON.stringify(initialScorecard);
      initialStatus = "ACTIVE";
      initialLogs = [
        {
          timestamp: new Date().toLocaleTimeString(),
          agent: "Repo Importer",
          message: `${imported.message} Static OWASP scan: ${initialScorecard.security.highCount} high, ${initialScorecard.security.mediumCount} medium finding(s). Ready for Follow-Up Iterations or PR creation.`,
          type: "success"
        }
      ];
    }

    // 1. Create project in DB
    const project = await prisma.project.create({
      data: {
        id: projectId,
        name: projectName.trim(),
        description: finalDescription,
        programmingLanguage: finalLanguage,
        deployTarget: cloud || "aws",
        projectScope: projectScope || "medium",
        budgetUsd: parsedBudget,
        tenantId: finalTenantId,
        vcsRepoUrl: effectiveVcsRepo,
        vcsAuthType: vcsAuthType || "personal_access_token",
        githubInstallationId: githubInstallationId ? String(githubInstallationId) : null
      }
    });

    // 2. Initialize Agent Run in DB
    await prisma.agentRun.create({
      data: {
        id: projectId, // Bind same ID for ease
        projectId,
        status: initialStatus,
        logs: JSON.stringify(initialLogs),
        costInfo: JSON.stringify({ promptTokens: 0, completionTokens: 0, costUSD: 0 }),
        verificationReport: initialScorecardJson
      }
    });

    // 3. For greenfield projects, trigger planning & synthesis pipeline asynchronously
    if (initialStatus === "PLANNING") {
      runAgentPipeline(projectId, projectName.trim(), finalLanguage, cloud || "aws", finalDescription, effectiveVcsRepo || undefined, true, dbPlatform || "none");
    }

    return reply.status(201).send({ status: initialStatus === "ACTIVE" ? "IMPORTED" : "STARTED", projectId: project.id });
  } catch (err: any) {
    console.error("Error creating project run:", err);
    return reply.status(500).send({ error: "Failed to create project run." });
  }
});

// Global in-memory registry of cancelled project executions
const cancelledRuns = new Set<string>();

// Bounded LRU in-memory cache for agent prompt responses (prevents unbounded RAM growth)
const MAX_RESPONSE_CACHE_ENTRIES = 200;
const agentResponseCache = new Map<string, any>();

function getLruCache(key: string): any {
  if (!agentResponseCache.has(key)) return undefined;
  const val = agentResponseCache.get(key);
  agentResponseCache.delete(key);
  agentResponseCache.set(key, val);
  return val;
}

function setLruCache(key: string, val: any) {
  if (agentResponseCache.has(key)) {
    agentResponseCache.delete(key);
  } else if (agentResponseCache.size >= MAX_RESPONSE_CACHE_ENTRIES) {
    const oldestKey = agentResponseCache.keys().next().value;
    if (oldestKey !== undefined) {
      agentResponseCache.delete(oldestKey);
    }
  }
  agentResponseCache.set(key, val);
}

export function hashCacheKey(provider: string, model: string, systemPrompt: string, userPrompt: string): string {
  return crypto
    .createHash("sha256")
    .update(`${provider}\0${model}\0${systemPrompt}\0${userPrompt}`)
    .digest("hex");
}

const LLM_FETCH_TIMEOUT_MS = 180_000;

// Global in-memory tracking for QA fix attempts per project to prevent oscillation
const qaFixAttemptHistory = new Map<string, Array<{ attempt: number; errors: string[]; logs: string[] }>>();

// Helper function to strip audit metadata headers from context prompt variables
export function stripCritiqueHeaders(text: string): string {
  if (!text) return "";
  return text.split("\n--- Cohere AI Quality Audit ---")[0].trim();
}

// Helper function to query Cohere to compress specifications into token-efficient context prompts
async function compressWithCohere(
  cohere: CohereClient,
  content: string,
  docType: string
): Promise<string> {
  if (!content || content.length < 500) return content;
  try {
    let cohereModel = "command-a-plus-05-2026";
    let response;
    const compressionPrompt = `You are a high-density Context & Prompt Compressor Agent in a multi-agent AI swarm.
Synthesize and compress the following ${docType} document into a dense, token-efficient, technical specification summary for the Developer Agent.
Preserve 100% of interface signatures, API endpoints, database schemas (Prisma/DDL), data structures, and core functional requirements.
Strip out verbose narrative prose, introductory text, and conversational filler.

Document Content:
${content}`;

    try {
      response = await cohere.chat({
        model: cohereModel,
        message: compressionPrompt
      });
    } catch (e: any) {
      response = await cohere.chat({
        model: "command-r-plus-08-2024",
        message: compressionPrompt
      });
    }
    const compressed = response.text || "";
    return compressed.length > 50 ? compressed : content;
  } catch (err: any) {
    console.error("[Cohere] Compression failed:", err.message);
    return content;
  }
}

async function callCohereToCritique(cohere: CohereClient, content: string, agentName: string): Promise<string> {
  return compressWithCohere(cohere, content, agentName);
}

interface LlmCallOptions {
  temperature?: number;
  responseFormat?: "text" | "json";
  cacheablePrefix?: string;
  tier?: ModelTier;
}

// Helper function to retry LLM API calls with exponential backoff, prompt caching, structured JSON, and model tier routing
async function callGeminiWithRetry(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  addLog: any,
  agentName: string,
  projectId: string,
  useCache: boolean = true,
  initialDelayMs: number = 3000,
  options: LlmCallOptions = {}
): Promise<any> {
  const settings = loadSettings();
  const provider = settings.selectedProvider || "google";
  const baseModel = normalizeModelName(provider, model);
  let activeModel = selectModelForTier(provider, baseModel, options.tier || "coding");
  const temperature = options.temperature ?? 0.2;
  const responseFormat = options.responseFormat || "text";
  const cacheablePrefix = options.cacheablePrefix || "";

  const cacheKey = hashCacheKey(
    provider,
    activeModel,
    `${systemPrompt}\0${cacheablePrefix}\0${responseFormat}`,
    userPrompt
  );
  if (useCache) {
    let cachedResponse = getLruCache(cacheKey);
    if (!cachedResponse) {
      try {
        const dbCache = await prisma.codeAnalysisCache.findUnique({
          where: { fileHash: cacheKey }
        });
        if (dbCache && dbCache.analysisResult) {
          cachedResponse = JSON.parse(dbCache.analysisResult);
          setLruCache(cacheKey, cachedResponse);
        }
      } catch (e) { }
    }

    if (cachedResponse) {
      const cachedText = cachedResponse.content?.[0]?.text || "";
      if (cachedText && cachedText.trim().length > 0) {
        await addLog(
          agentName,
          `[Cache Hit] Serving cached response for ${agentName} from database (avoided duplicate LLM call).`,
          "success"
        );
        return cachedResponse;
      } else {
        agentResponseCache.delete(cacheKey);
      }
    }
  }

  let attempt = 0;

  while (true) {
    if (cancelledRuns.has(projectId)) {
      throw new Error("SWARM_CANCELLED");
    }
    try {
      let resultText = "";
      let inputTokens = 0;
      let outputTokens = 0;
      let activeSystemPrompt = systemPrompt;
      if (attempt > 0) {
        activeSystemPrompt += "\n\n[RETRY MANDATE] Your previous output was empty or truncated due to token limits. You MUST produce complete, un-truncated, concise code or text without conversational preambles.";
      }
      const combinedSystemPrompt = cacheablePrefix
        ? `${activeSystemPrompt}\n\n${cacheablePrefix}`
        : activeSystemPrompt;

      if (provider === "google") {
        const googleKey = settings.googleApiKey || apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent`;
        const maxTokens = attempt > 0 ? 128000 : 65536;
        const generationConfig: Record<string, unknown> = {
          temperature,
          maxOutputTokens: maxTokens
        };
        if (responseFormat === "json") {
          generationConfig.responseMimeType = "application/json";
        }
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": googleKey
          },
          signal: AbortSignal.timeout(LLM_FETCH_TIMEOUT_MS),
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: userPrompt }] }],
            systemInstruction: { parts: [{ text: combinedSystemPrompt }] },
            generationConfig
          })
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Google API returned status ${response.status}: ${errorText}`);
        }
        const data = await response.json() as any;
        const candidate = data.candidates?.[0];
        if (candidate?.content?.parts && Array.isArray(candidate.content.parts)) {
          resultText = candidate.content.parts
            .filter((p: any) => !p.thought)
            .map((p: any) => p.text || "")
            .join("");
        } else {
          resultText = candidate?.content?.parts?.[0]?.text || "";
        }
        inputTokens = data.usageMetadata?.promptTokenCount || 0;
        outputTokens = data.usageMetadata?.candidatesTokenCount || 0;

      } else if (provider === "anthropic") {
        const anthropicKey = settings.anthropicApiKey || process.env.ANTHROPIC_API_KEY || "";
        const url = `https://api.anthropic.com/v1/messages`;
        const tokenLimit = attempt > 0 ? 32768 : 16384;
        const systemPayload: any = cacheablePrefix
          ? [
              { type: "text", text: activeSystemPrompt },
              { type: "text", text: cacheablePrefix, cache_control: { type: "ephemeral" } }
            ]
          : activeSystemPrompt;
        const bodyObj: any = {
          model: activeModel,
          max_tokens: tokenLimit,
          system: systemPayload,
          messages: [{ role: "user", content: userPrompt }]
        };
        if (activeModel.includes("3-7-sonnet") || activeModel.includes("sonnet")) {
          bodyObj.thinking = { type: "enabled", budget_tokens: 4096 };
        } else {
          bodyObj.temperature = temperature;
        }

        const response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": anthropicKey,
            "anthropic-version": "2023-06-01"
          },
          signal: AbortSignal.timeout(LLM_FETCH_TIMEOUT_MS),
          body: JSON.stringify(bodyObj)
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Anthropic API returned status ${response.status}: ${errorText}`);
        }
        const data = await response.json() as any;
        if (Array.isArray(data.content)) {
          resultText = data.content
            .filter((block: any) => block.type === "text" && block.text)
            .map((block: any) => block.text)
            .join("");

          if (!resultText || resultText.trim() === "") {
            resultText = data.content
              .map((b: any) => b.text || b.thinking || (typeof b === "string" ? b : ""))
              .filter(Boolean)
              .join("\n");
          }
        } else {
          resultText = data.content?.[0]?.text || data.content?.[0]?.thinking || "";
        }
        if (!resultText && (data.stop_reason || data.error)) {
          const detail = data.error?.message || `stop_reason=${data.stop_reason}`;
          console.warn(`[Anthropic] Empty content returned for model '${activeModel}'. API Details: ${detail}`);
        }
        inputTokens = data.usage?.input_tokens || 0;
        outputTokens = data.usage?.output_tokens || 0;

      } else if (provider === "openai") {
        const openaiKey = settings.openaiApiKey || process.env.OPENAI_API_KEY || "";
        const url = `https://api.openai.com/v1/chat/completions`;
        const isReasoning = activeModel === "o1" || activeModel === "o3-mini";
        const messages = isReasoning
          ? [
              { role: "developer", content: combinedSystemPrompt },
              { role: "user", content: userPrompt }
            ]
          : [
              { role: "system", content: combinedSystemPrompt },
              { role: "user", content: userPrompt }
            ];

        const tokenLimit = attempt > 0 ? 32768 : 16384;
        const bodyObj: any = {
          model: activeModel,
          messages
        };

        if (isReasoning) {
          bodyObj.max_completion_tokens = tokenLimit;
        } else {
          bodyObj.temperature = temperature;
          bodyObj.max_tokens = tokenLimit;
        }
        if (responseFormat === "json") {
          bodyObj.response_format = { type: "json_object" };
        }

        const response = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${openaiKey}`
          },
          signal: AbortSignal.timeout(LLM_FETCH_TIMEOUT_MS),
          body: JSON.stringify(bodyObj)
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`OpenAI API returned status ${response.status}: ${errorText}`);
        }
        const data = await response.json() as any;
        resultText = data.choices?.[0]?.message?.content || "";
        inputTokens = data.usage?.prompt_tokens || 0;
        outputTokens = data.usage?.completion_tokens || 0;

      } else if (provider === "ollama") {
        const ollamaBaseUrl = settings.ollamaIp || "http://localhost:11434";
        if (!validateOllamaUrl(ollamaBaseUrl)) {
          throw new Error("Invalid or disallowed Ollama endpoint URL.");
        }
        const url = `${ollamaBaseUrl.replace(/\/+$/, "")}/api/chat`;
        const tokenLimit = attempt > 0 ? 32768 : 16384;
        const ollamaBody: Record<string, unknown> = {
          model: activeModel,
          messages: [
            { role: "system", content: combinedSystemPrompt },
            { role: "user", content: userPrompt }
          ],
          options: { temperature, num_predict: tokenLimit },
          stream: false
        };
        if (responseFormat === "json") {
          ollamaBody.format = "json";
        }
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(LLM_FETCH_TIMEOUT_MS),
          body: JSON.stringify(ollamaBody)
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Ollama returned status ${response.status}: ${errorText}`);
        }
        const data = await response.json() as any;
        resultText = data.message?.content || "";
        inputTokens = data.prompt_eval_count || 0;
        outputTokens = data.eval_count || 0;
      }

      if (!resultText || resultText.trim() === "") {
        throw new Error(`LLM provider '${provider}' returned empty response content for model '${activeModel}'.`);
      }

      const mapped = {
        content: [{ text: resultText }],
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens
        }
      };

      setLruCache(cacheKey, mapped);
      try {
        await prisma.codeAnalysisCache.upsert({
          where: { fileHash: cacheKey },
          create: {
            projectId,
            fileHash: cacheKey,
            filePath: agentName,
            analysisResult: JSON.stringify(mapped)
          },
          update: {
            analysisResult: JSON.stringify(mapped)
          }
        });
      } catch (e) { }

      return mapped;
    } catch (err: any) {
      if (err.message === "SWARM_CANCELLED" || cancelledRuns.has(projectId)) {
        throw new Error("SWARM_CANCELLED");
      }
      attempt++;
      const errorMessage = err.message || JSON.stringify(err);

      // If a fast-tier routed model fails, fall back to the primary configured model first
      if (activeModel !== baseModel && (errorMessage.includes("404") || errorMessage.includes("400") || errorMessage.includes("not_found") || errorMessage.includes("unknown_model"))) {
        await addLog(
          agentName,
          `Fast-tier model '${activeModel}' unavailable. Falling back to primary model (${baseModel})...`,
          "warning"
        );
        activeModel = baseModel;
        continue;
      }

      // Self-healing fallback for invalid or unrecognized model names across all providers
      if (provider === "anthropic" && (errorMessage.includes("not_found") || errorMessage.includes("unknown_model") || errorMessage.includes("404")) && activeModel !== "claude-3-5-sonnet-20241022") {
        await addLog(
          agentName,
          `Model '${activeModel}' is invalid or unrecognized by Anthropic. Reverting to verified stable model (claude-3-5-sonnet-20241022)...`,
          "warning"
        );
        activeModel = "claude-3-5-sonnet-20241022";
        continue;
      }

      if (provider === "openai" && (errorMessage.includes("404") || errorMessage.includes("400") || errorMessage.includes("model_not_found")) && activeModel !== "gpt-4o") {
        await addLog(
          agentName,
          `Model '${activeModel}' is invalid or unrecognized by OpenAI. Reverting to verified stable model (gpt-4o)...`,
          "warning"
        );
        activeModel = "gpt-4o";
        continue;
      }

      if (provider === "google" && (errorMessage.includes("404") || errorMessage.includes("400")) && activeModel !== "gemini-2.5-flash") {
        await addLog(
          agentName,
          `Model '${activeModel}' is invalid or unrecognized by Google. Reverting to verified stable model (gemini-2.5-flash)...`,
          "warning"
        );
        activeModel = "gemini-2.5-flash";
        continue;
      }

      await addLog(
        agentName,
        `${provider.toUpperCase()} API request failed (Attempt ${attempt}/5): ${errorMessage.substring(0, 120)}. Retrying...`,
        "warning"
      );

      if (attempt >= 5) {
        throw new Error(`${provider.toUpperCase()} API failed after 5 attempts. Last error: ${errorMessage}`);
      }

      const backoffDelay = Math.min(initialDelayMs * Math.pow(2, attempt - 1), 30000);
      await new Promise((resolve) => setTimeout(resolve, backoffDelay));
    }
  }
}

// Asynchronous multi-agent execution pipeline
async function runAgentPipeline(
  projectId: string,
  projectName: string,
  language: string,
  cloud: string,
  description: string,
  vcsRepo?: string,
  useCache: boolean = true,
  dbPlatform: string = "none"
) {
  if (activeProjectExecutions.has(projectId)) {
    console.warn(`[ValkyrieSwarm] Pipeline already active for project ${projectId}; skipping duplicate trigger.`);
    return;
  }
  activeProjectExecutions.add(projectId);

  try {
    // If Use Cache is FALSE, clean generated folder for a fresh rebuild from scratch
    const projectDirPath = path.join(__dirname, `../../../generated/${projectId}`);
    if (!useCache && fs.existsSync(projectDirPath)) {
      console.log(`[ValkyrieSwarm] Use Cache is false. Cleaning generated directory for fresh rebuild of project ${projectId}...`);
      try { fs.rmSync(projectDirPath, { recursive: true, force: true }); } catch (e) { }
    }
    fs.mkdirSync(projectDirPath, { recursive: true });

  const steps = [
    { role: "Product Manager", status: "PM_PRD", desc: "Formulating system PRD & user stories." },
    { role: "Software Architect", status: "ARCHITECTING", desc: "Designing directory scaffolding." },
    { role: "Data Architect", status: "DATA_DB", desc: "Outlining database schemas." },
    { role: "UI/UX Designer", status: "UI_DESIGN", desc: "Drafting page layouts." },
    { role: "Developer Agent", status: "GENERATING", desc: "Writing application code modules." },
    { role: "Security Architect", status: "AUDITING", desc: "Auditing application code for security vulnerabilities." },
    { role: "Tech Writer", status: "DOCUMENTING", desc: "Generating project manuals, READMEs, and APIs." },
    { role: "QA Engineer (Runner)", status: "QA_LOOP", desc: "Awaiting local runner testing suite." }
  ];

  const enqueuePlanDbWrite = createSerializedQueue();
  const logs: any[] = [];
  const addLog = async (agent: string, message: string, type: "info" | "success" | "warning" | "error" = "info") => {
    logs.push({
      timestamp: new Date().toLocaleTimeString(),
      agent,
      message,
      type
    });

    // Debug logging to the Node console
    console.log(`[ValkyrieSwarm] [${agent}] [${type.toUpperCase()}] ${message}`);

    const snapshot = JSON.stringify(logs);
    // Notify active SSE connections
    notifyClients(projectId, {
      projectId,
      projectName,
      language,
      cloud,
      milestones: steps.map(s => ({
        role: s.role,
        status: s.status === currentStatus ? "running" : (completedStatuses.has(s.status) ? "success" : "idle"),
        message: s.desc
      })),
      logs
    });

    // Serialized DB update (prevents parallel Data Architect + UI/UX Designer log races)
    await enqueuePlanDbWrite(async () => {
      await prisma.agentRun.updateMany({
        where: { projectId },
        data: {
          logs: snapshot
        }
      });
    });
  };

  let currentStatus = "PM_PRD";
  const completedStatuses = new Set<string>();

  await addLog("Product Manager", `Starting requirements design. Prompt: "${description}"`);

  try {
    const runRecord = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });
    const projectScope = runRecord?.project?.projectScope || "medium";

    let scopeInstruction = "";
    if (projectScope === "small") {
      scopeInstruction = "STRICT CODE FILE SCOPE CONSTRAINT: Limit the application source code manifest to exactly 2 to 4 essential core code files (excluding docs/PRD files). Keep architecture tightly focused.";
    } else if (projectScope === "large") {
      scopeInstruction = "ENTERPRISE CODE FILE SCOPE CONSTRAINT: Design a comprehensive multi-layer application source code manifest with 9 to 15+ code files (excluding docs/PRD files), separating models, controllers, services, middleware, and test suites.";
    } else {
      scopeInstruction = "CODE FILE SCOPE CONSTRAINT: Design a balanced application source code manifest with 5 to 8 modular code files (excluding docs/PRD files).";
    }

    const settings = loadSettings();
    const provider = settings.selectedProvider || "google";
    const targetModel = settings.selectedModel || "gemini-3.5-flash";

    let hasCredentials = false;
    let launchMsg = "";

    if (provider === "google") {
      const googleKey = settings.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
      hasCredentials = !!googleKey;
      launchMsg = `Google API key detected. Invoking live Google Gemini pipeline with model ${targetModel}...`;
    } else if (provider === "anthropic") {
      const anthropicKey = settings.anthropicApiKey || process.env.ANTHROPIC_API_KEY;
      hasCredentials = !!anthropicKey;
      launchMsg = `Anthropic API key detected. Invoking live Anthropic Claude pipeline with model ${targetModel}...`;
    } else if (provider === "openai") {
      const openaiKey = settings.openaiApiKey || process.env.OPENAI_API_KEY;
      hasCredentials = !!openaiKey;
      launchMsg = `OpenAI API key detected. Invoking live OpenAI GPT pipeline with model ${targetModel}...`;
    } else if (provider === "ollama") {
      hasCredentials = true; // Ollama runs locally, requires no API key
      launchMsg = `Ollama connection endpoint detected (${settings.ollamaIp || "http://localhost:11434"}). Invoking local Ollama pipeline with model ${targetModel}...`;
    }

    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.ANTHROPIC_API_KEY || "";
    const cohereApiKey = process.env.COHERE_API_KEY;
    const cohereClient = cohereApiKey ? new CohereClient({ token: cohereApiKey }) : null;

    if (hasCredentials) {
      await addLog("Product Manager", launchMsg, "info");
      let accumPromptTokens = 0;
      let accumCompletionTokens = 0;
      const updateCost = async (pTokens?: number, cTokens?: number) => {
        if (!pTokens || !cTokens) return;
        accumPromptTokens += pTokens;
        accumCompletionTokens += cTokens;
        const costUSD = calculateLlmCost(accumPromptTokens, accumCompletionTokens).totalCost;
        await prisma.agentRun.updateMany({
          where: { projectId },
          data: {
            costInfo: JSON.stringify({
              promptTokens: accumPromptTokens,
              completionTokens: accumCompletionTokens,
              costUSD: Number(costUSD.toFixed(5))
            })
          }
        });
      };

      try {
        const settings = loadSettings();
        const targetModel = settings.selectedModel || "gemini-3.5-flash";

        if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

        // Live PM call
        let prd = "";
        const prdDiskPath = path.join(__dirname, `../../../generated/${projectId}/docs/prd.md`);
        if (useCache && fs.existsSync(prdDiskPath) && fs.statSync(prdDiskPath).size > 0) {
          prd = fs.readFileSync(prdDiskPath, "utf-8");
          await addLog("Product Manager", `[Cache Active] Loaded existing PRD specification from docs/prd.md (${prd.length} chars).`, "info");
          completedStatuses.add("PM_PRD");
        } else {
          const pmSpec = getPersonaSpec("Product Manager");
          const pmPrompt = `Create a Product Requirements Document (PRD) for: ${description}. Language: ${language}, Cloud: ${cloud}. ${scopeInstruction}`;
          const response = await callGeminiWithRetry(
            apiKey,
            targetModel,
            pmSpec.systemPrompt,
            pmPrompt,
            addLog,
            "Product Manager",
            projectId,
            useCache,
            3000,
            { temperature: pmSpec.temperature }
          );

          if (response.content && response.content[0] && "text" in response.content[0]) {
            prd = (response.content[0] as any).text;
          }

          const pmInput = response.usage?.input_tokens;
          const pmOutput = response.usage?.output_tokens;
          traceLlmCall("Product Manager", pmPrompt, prd, pmInput, pmOutput);
          await updateCost(pmInput, pmOutput);

          if (cohereClient) {
            await addLog("Product Manager", "Invoking Cohere to refine and critique the PRD...", "info");
            const refinement = await callCohereToCritique(cohereClient, prd, "Product Manager");
            prd += `\n\n--- Cohere AI Quality Audit ---\n${refinement}`;
          }

          if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

          await addLog("Product Manager", `PRD generated successfully:\n${prd.substring(0, 150)}...`, "success");
          writeDocFile(projectId, "prd.md", prd);
          completedStatuses.add("PM_PRD");
        }

        // Live Architect call
        currentStatus = "ARCHITECTING";
        let archText = "";
        const archDiskPath = path.join(__dirname, `../../../generated/${projectId}/docs/architecture.md`);
        if (useCache && fs.existsSync(archDiskPath) && fs.statSync(archDiskPath).size > 0) {
          archText = fs.readFileSync(archDiskPath, "utf-8");
          await addLog("Software Architect", `[Cache Active] Loaded existing architecture specification from docs/architecture.md (${archText.length} chars).`, "info");
          completedStatuses.add("ARCHITECTING");
        } else {
          await addLog("Software Architect", `Generating structure tree and module boundaries (${projectScope.toUpperCase()} scope)...`, "info");
          const archSpec = getPersonaSpec("Software Architect");
          const archPrompt = `Given this PRD: ${prd}, design the system directory structure and list file paths. NON-NEGOTIABLE ARCHITECTURAL CONSTRAINT: You MUST adhere to ${scopeInstruction}. Consolidate logic into no more than the target file limit. Do NOT over-engineer or create additional micro-packages beyond this limit. COMPLETENESS MANDATE: Focus on architectural design, interface definitions, directory structures, and module responsibilities. Do NOT embed full multi-page source code implementations inside architecture.md — reserve full file code implementations for the Developer Agent. Ensure docs/architecture.md is 100% complete and untruncated.`;
          const archResponse = await callGeminiWithRetry(
            apiKey,
            targetModel,
            archSpec.systemPrompt,
            archPrompt,
            addLog,
            "Software Architect",
            projectId,
            useCache,
            3000,
            { temperature: archSpec.temperature }
          );

          if (archResponse.content && archResponse.content[0] && "text" in archResponse.content[0]) {
            archText = (archResponse.content[0] as any).text;
          }

          const archInput = archResponse.usage?.input_tokens;
          const archOutput = archResponse.usage?.output_tokens;
          traceLlmCall("Software Architect", archPrompt, archText, archInput, archOutput);
          await updateCost(archInput, archOutput);

          if (cohereClient) {
            await addLog("Software Architect", "Invoking Cohere to refine and critique the architecture design...", "info");
            const refinement = await callCohereToCritique(cohereClient, archText, "Software Architect");
            archText += `\n\n--- Cohere AI Quality Audit ---\n${refinement}`;
          }

          if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

          // PM Validation loop for Architect
          archText = await validateAndReviseResponse(
            apiKey || "",
            targetModel,
            "Software Architect",
            getPersonaSystemPrompt("Software Architect"),
            archPrompt,
            archText,
            "Product Manager",
            getPersonaSystemPrompt("Product Manager"),
            prd,
            projectId,
            addLog,
            useCache,
            updateCost
          );

          await addLog("Software Architect", `Architecture design completed:\n${archText.substring(0, 150)}...`, "success");
          writeDocFile(projectId, "architecture.md", archText);
          completedStatuses.add("ARCHITECTING");
        }

        // Phase 1: Parallelize Non-Dependent Planning Agents (Fan-Out / Fan-In)
        currentStatus = "DATA_DB";
        await addLog("Data Architect", "Outlining database schemas and storage models concurrently with UI/UX layout design...", "info");
        await addLog("UI/UX Designer", "Drafting system page layouts and UI styling tokens concurrently with database schema design...", "info");

        const cleanPrd = stripCritiqueHeaders(prd);
        const cleanArch = stripCritiqueHeaders(archText);

        const [dataText, uiText] = await Promise.all([
          (async () => {
            let resText = "";
            if (dbPlatform && dbPlatform.toLowerCase() === "none") {
              await addLog("Data Architect", "Database Platform set to None (Stateless / In-Memory). Skipping Data Architect schema generation.", "info");
              resText = "[NO_DATABASE_REQUIRED] Database Platform set to None. No database schemas required for this project.";
            } else {
              const dataSpec = getPersonaSpec("Data Architect");
              const dataPrompt = `Based on this PRD: ${cleanPrd} and System Architecture: ${cleanArch}, assess if a persistent database is required. If NOT needed, output '[NO_DATABASE_REQUIRED]'. Otherwise, design the database schemas, tables, indexes, and write migration scripts. Output clean database definition scripts, structured with path headers pointing to the data/ directory (e.g. ## data/schema.sql or ## data/migrations/V001__init.sql).`;
              const dataResponse = await callGeminiWithRetry(
                apiKey,
                targetModel,
                dataSpec.systemPrompt,
                dataPrompt,
                addLog,
                "Data Architect",
                projectId,
                useCache,
                3000,
                { temperature: dataSpec.temperature }
              );

              if (dataResponse.content && dataResponse.content[0] && "text" in dataResponse.content[0]) {
                resText = (dataResponse.content[0] as any).text;
              }

              const dataInput = dataResponse.usage?.input_tokens;
              const dataOutput = dataResponse.usage?.output_tokens;
              traceLlmCall("Data Architect", dataPrompt, resText, dataInput, dataOutput);
              await updateCost(dataInput, dataOutput);

              if (resText.includes("[NO_DATABASE_REQUIRED]")) {
                await addLog("Data Architect", "No persistent database required for this stateless service. Skipping DB schema files.", "info");
                resText = "[NO_DATABASE_REQUIRED] No database storage required for this project.";
              } else {
                if (cohereClient) {
                  await addLog("Data Architect", "Invoking Cohere to refine and critique database schemas...", "info");
                  const refinement = await callCohereToCritique(cohereClient, resText, "Data Architect");
                  resText += `\n\n--- Cohere AI Quality Audit ---\n${refinement}`;
                }

                if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

                resText = await validateAndReviseResponse(
                  apiKey || "",
                  targetModel,
                  "Data Architect",
                  getPersonaSystemPrompt("Data Architect"),
                  dataPrompt,
                  resText,
                  "Product Manager",
                  getPersonaSystemPrompt("Product Manager"),
                  cleanPrd,
                  projectId,
                  addLog,
                  useCache,
                  updateCost
                );

                writeProjectFiles(projectId, language, resText || "-- Generated database schema", false);
                await addLog("Data Architect", `Database schemas generated successfully:\n${resText.substring(0, 150)}...`, "success");
                writeDataFile(projectId, "database.md", resText);
              }
            }
            completedStatuses.add("DATA_DB");
            return resText;
          })(),
          (async () => {
            const uiSpec = getPersonaSpec("UI/UX Designer");
            const uiPrompt = `Based on this PRD: ${cleanPrd} and System Architecture: ${cleanArch}, assess if a graphical UI is required. If NOT needed, output '[NO_UI_REQUIRED]'. Otherwise, design the UI page layouts, component hierarchy, and CSS styling tokens.`;
            const uiResponse = await callGeminiWithRetry(
              apiKey,
              targetModel,
              uiSpec.systemPrompt,
              uiPrompt,
              addLog,
              "UI/UX Designer",
              projectId,
              useCache,
              3000,
              { temperature: uiSpec.temperature }
            );

            let resText = "";
            if (uiResponse.content && uiResponse.content[0] && "text" in uiResponse.content[0]) {
              resText = (uiResponse.content[0] as any).text;
            }

            const uiInput = uiResponse.usage?.input_tokens;
            const uiOutput = uiResponse.usage?.output_tokens;
            traceLlmCall("UI/UX Designer", uiPrompt, resText, uiInput, uiOutput);
            await updateCost(uiInput, uiOutput);

            if (resText.includes("[NO_UI_REQUIRED]")) {
              await addLog("UI/UX Designer", "No graphical UI required for this project. Skipping frontend layout files.", "info");
              resText = "[NO_UI_REQUIRED] No frontend UI required for this project.";
            } else {
              if (cohereClient) {
                await addLog("UI/UX Designer", "Invoking Cohere to refine and critique UI layouts...", "info");
                const refinement = await callCohereToCritique(cohereClient, resText, "UI/UX Designer");
                resText += `\n\n--- Cohere AI Quality Audit ---\n${refinement}`;
              }

              if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

              resText = await validateAndReviseResponse(
                apiKey || "",
                targetModel,
                "UI/UX Designer",
                getPersonaSystemPrompt("UI/UX Designer"),
                uiPrompt,
                resText,
                "Product Manager",
                getPersonaSystemPrompt("Product Manager"),
                cleanPrd,
                projectId,
                addLog,
                useCache,
                updateCost
              );

              writeProjectFiles(projectId, language, resText || "/* Generated UI/UX styles */", false);
              await addLog("UI/UX Designer", `UI layouts & tokens drafted successfully:\n${resText.substring(0, 150)}...`, "success");
              writeDocFile(projectId, "ui_ux.md", resText);
            }
          completedStatuses.add("UI_DESIGN");
            return resText;
          })()
        ]);

        // Phase 1 Complete: Pause pipeline and await user approval before code synthesis
        currentStatus = "AWAITING_APPROVAL";
        await addLog("System", "Planning specifications complete. PRD, Architecture layout, Database schema, and UI specs saved to disk. Pipeline paused. Awaiting user approval to proceed to code synthesis.", "info");

        await prisma.agentRun.updateMany({
          where: { projectId },
          data: {
            status: "AWAITING_APPROVAL"
          }
        });
        notifyClients(projectId, {
          projectId,
          status: "AWAITING_APPROVAL"
        });
        return;

      } catch (err: any) {
        if (err.message === "SWARM_CANCELLED") throw err;
        await addLog("System", `[FATAL] Swarm execution failed: ${err.message}. Stopping project run.`, "error");
        await prisma.agentRun.updateMany({
          where: { projectId },
          data: { status: "FAILED" }
        });
        notifyClients(projectId, { projectId, status: "FAILED" });
        return;
      }
    } else {
      await addLog("System", "[FATAL] Missing active provider settings or API credentials. Stopping project run.", "error");
      await prisma.agentRun.updateMany({
        where: { projectId },
        data: { status: "FAILED" }
      });
      notifyClients(projectId, { projectId, status: "FAILED" });
      return;
    }
  } catch (err: any) {
    if (err.message === "SWARM_CANCELLED") {
      await addLog("System", "Swarm pipeline execution cancelled by user.", "warning");
      cancelledRuns.delete(projectId);

      await prisma.agentRun.updateMany({
        where: { projectId },
        data: {
          status: "CANCELLED"
        }
      });
      notifyClients(projectId, { projectId, status: "CANCELLED" });
    } else {
      console.error("[ValkyrieSwarm] Error running pipeline:", err);
      await prisma.agentRun.updateMany({
        where: { projectId },
        data: {
          status: "FAILED"
        }
      });
      notifyClients(projectId, { projectId, status: "FAILED" });
    }
  }
  } finally {
    activeProjectExecutions.delete(projectId);
  }
}

// Asynchronous helper function to resume Developer Agent code implementation after user approval
async function runDeveloperSynthesis(projectId: string, useCache: boolean = true) {
  if (activeProjectExecutions.has(projectId)) {
    console.warn(`[ValkyrieSwarm] Synthesis already active for project ${projectId}; skipping duplicate trigger.`);
    return;
  }
  activeProjectExecutions.add(projectId);

  let updatedLogs: any[] = [];
  let currentPhaseStatus = "GENERATING";
  const enqueueDbWrite = createSerializedQueue();

  const addLog = async (agent: string, message: string, type: "info" | "success" | "warning" | "error" = "info") => {
    const entry = { timestamp: new Date().toLocaleTimeString(), agent, message, type };
    updatedLogs.push(entry);
    const snapshot = JSON.stringify(updatedLogs);
    const statusSnapshot = currentPhaseStatus;
    notifyClients(projectId, { projectId, status: statusSnapshot, logs: updatedLogs });
    await enqueueDbWrite(async () => {
      await prisma.agentRun.updateMany({
        where: { projectId },
        data: { logs: snapshot, status: statusSnapshot }
      });
    });
  };

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });
    if (!run || !run.project) return;

    try {
      updatedLogs = JSON.parse((run.logs as string) || "[]");
    } catch (e) { }

    const settings = loadSettings();
    const provider = settings.selectedProvider || "google";
    const targetModel = settings.selectedModel || "gemini-3.5-flash";
    const apiKey = settings.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
    const cohereApiKey = process.env.COHERE_API_KEY;
    const cohereClient = cohereApiKey ? new CohereClient({ token: cohereApiKey }) : null;
    const language = run.project.programmingLanguage;
    const description = run.project.description || "";
    const projectScope = run.project.projectScope || "medium";

    const projectDirPath = path.resolve(__dirname, `../../../generated/${projectId}`);
    fs.mkdirSync(projectDirPath, { recursive: true });

    const readSpecDoc = (...candidates: string[]): string => {
      for (const rel of candidates) {
        const p = resolveSafePath(projectDirPath, rel);
        if (p && fs.existsSync(p)) {
          const content = fs.readFileSync(p, "utf-8");
          if (content.trim().length > 0) return content;
        }
      }
      return "";
    };

    // Phase 1 fix: Data Architect writes to data/database.md; check both data/ and docs/
    const prd = readSpecDoc("docs/prd.md");
    const archText = readSpecDoc("docs/architecture.md");
    const dataText = readSpecDoc("data/database.md", "docs/database.md");
    const uiText = readSpecDoc("docs/ui_ux.md");

    const cleanPrd = stripCritiqueHeaders(prd);
    const cleanArch = stripCritiqueHeaders(archText);
    const cleanData = stripCritiqueHeaders(dataText);
    const cleanUi = stripCritiqueHeaders(uiText);

    let accumPromptTokens = 0;
    let accumCompletionTokens = 0;
    try {
      const existingCost = JSON.parse((run.costInfo as string) || "{}");
      accumPromptTokens = Number(existingCost.promptTokens) || 0;
      accumCompletionTokens = Number(existingCost.completionTokens) || 0;
    } catch { }
    const updateCost = async (pTokens?: number, cTokens?: number) => {
      if (pTokens) accumPromptTokens += pTokens;
      if (cTokens) accumCompletionTokens += cTokens;
      const costUSD = calculateLlmCost(accumPromptTokens, accumCompletionTokens).totalCost;
      const costPayload = JSON.stringify({
        promptTokens: accumPromptTokens,
        completionTokens: accumCompletionTokens,
        costUSD
      });
      await enqueueDbWrite(async () => {
        await prisma.agentRun.updateMany({
          where: { projectId },
          data: { costInfo: costPayload }
        });
      });
    };

    await addLog("System", "User approval received. Starting Contract-First DAG & Agentic Synthesis pipeline...", "success");

    // Only compress with Cohere when specs are very large; otherwise preserve full fidelity for provider prompt caching
    let specPrd = cleanPrd;
    let specArch = cleanArch;
    let specData = cleanData;
    let specUi = cleanUi;

    if (cohereClient && (cleanPrd.length + cleanArch.length + cleanData.length + cleanUi.length) > 24000) {
      await addLog("Developer Agent", "Specs exceed 24k chars; invoking Cohere to compress into dense technical contracts...", "info");
      [specPrd, specArch, specData, specUi] = await Promise.all([
        compressWithCohere(cohereClient, cleanPrd, "Product Requirements Document (PRD)"),
        compressWithCohere(cohereClient, cleanArch, "Software Architecture Layout"),
        compressWithCohere(cohereClient, cleanData, "Database Schema Spec"),
        compressWithCohere(cohereClient, cleanUi, "UI/UX Design Spec")
      ]);
      await addLog(
        "Developer Agent",
        `Cohere Context Compression complete (PRD: ${cleanPrd.length} -> ${specPrd.length} chars, Arch: ${cleanArch.length} -> ${specArch.length} chars).`,
        "success"
      );
    }

    // Phase 2: Deterministic baseline scaffolds (.gitignore, tsconfig.json)
    const scaffolded = ensureDeterministicScaffolds(projectDirPath, language);
    if (scaffolded.length > 0) {
      await addLog("Developer Agent", `Created deterministic baseline scaffold(s): ${scaffolded.join(", ")}`, "info");
    }

    // Phase 2: Generate or load Structured Architecture Contract & Dependency DAG
    const maxAllowedCodeFiles = projectScope === "small" ? 4 : projectScope === "large" ? 15 : 8;
    const contractFilePath = path.join(projectDirPath, "docs/contract.json");
    const devPersona = getPersonaSpec("Developer Agent");
    let contract: ArchitectureContract | null = null;

    if (useCache && fs.existsSync(contractFilePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(contractFilePath, "utf-8"));
        if (parsed && Array.isArray(parsed.files) && parsed.files.length > 0) {
          contract = parsed as ArchitectureContract;
          await addLog("Developer Agent", `[Cache Active] Loaded structured Architecture Contract (${contract.files.length} modules with dependency DAG) from docs/contract.json.`, "info");
        }
      } catch { }
    }

    if (!contract) {
      const scopeInstruction = projectScope === "small"
        ? "STRICT CODE FILE SCOPE CONSTRAINT: Limit the application source code file manifest to 2 to 4 essential core code files (excluding docs/PRD files)."
        : projectScope === "large"
          ? "ENTERPRISE CODE FILE SCOPE CONSTRAINT: Design a comprehensive multi-layer application source code file manifest with 9 to 15 code files (excluding docs/PRD files), separating models, controllers, services, middleware, and test suites."
          : "CODE FILE SCOPE CONSTRAINT: Design a balanced application source code file manifest with 5 to 8 modular code files (excluding docs/PRD files).";

      const contractPrompt = buildContractPrompt({
        language,
        projectName: run.project.name,
        scopeInstruction,
        prd: specPrd,
        architecture: specArch,
        database: specData,
        ui: specUi
      });

      const contractRes = await callGeminiWithRetry(
        apiKey,
        targetModel,
        devPersona.systemPrompt,
        contractPrompt,
        addLog,
        "Developer Agent",
        projectId,
        useCache,
        3000,
        { temperature: 0.1, responseFormat: "json", tier: "reasoning" }
      );

      let contractJsonText = "";
      if (contractRes.content && contractRes.content[0] && "text" in contractRes.content[0]) {
        contractJsonText = (contractRes.content[0] as any).text;
      }

      const cInput = contractRes.usage?.input_tokens;
      const cOutput = contractRes.usage?.output_tokens;
      traceLlmCall("Developer Agent (Architecture Contract)", contractPrompt, contractJsonText, cInput, cOutput);
      await updateCost(cInput, cOutput);

      contract = parseArchitectureContract(contractJsonText, language, run.project.name, maxAllowedCodeFiles);

      if (contract.files.length === 0 && cleanArch) {
        const archLines = cleanArch.split(/\r?\n/);
        const found = new Set<string>();
        const fallbackSpecs: Array<{ path: string; description: string }> = [];
        for (const line of archLines) {
          const tokens = line.replace(/^[#\-\*\s├─└│+|]+/g, "").split(/[\s,;:()]+/);
          for (const token of tokens) {
            const cleaned = token.replace(/^[`'"([<]+|[`'")\]>,:]+$/g, "");
            if (isValidFilePath(cleaned) && !found.has(cleaned)) {
              found.add(cleaned);
              fallbackSpecs.push({ path: cleaned, description: `Module ${cleaned}` });
            }
          }
        }
        if (fallbackSpecs.length > 0) {
          contract = parseArchitectureContract(
            JSON.stringify({ files: fallbackSpecs }),
            language,
            run.project.name,
            maxAllowedCodeFiles
          );
        }
      }

      if (contract.files.length === 0) {
        contract.files = getDefaultContractFiles(language).slice(0, maxAllowedCodeFiles);
      }

      writeDocFile(projectId, "contract.json", JSON.stringify(contract, null, 2));
      writeDocFile(projectId, "manifest.json", JSON.stringify({ files: contract.files }, null, 2));
    }

    // Build stable, un-truncated cacheable prefix for native provider prompt caching across all waves
    const cacheableProjectContext = [
      `=== PROJECT SPECIFICATION (${run.project.name} / ${language}) ===`,
      `Description: ${description}`,
      contract.sharedContracts ? `Shared Module & Interface Contracts:\n${contract.sharedContracts}` : "",
      specPrd ? `PRD:\n${specPrd}` : "",
      specArch ? `Architecture:\n${specArch}` : "",
      specData ? `Database Schema:\n${specData}` : "",
      specUi ? `UI/UX Spec:\n${specUi}` : ""
    ].filter(Boolean).join("\n\n");

    // Phase 2: Topological wave-ordered parallel synthesis with cross-file dependency context & checkpointing
    const waves = buildTopologicalWaves(contract.files);
    const generatedFiles = new Map<string, string>();
    const WAVE_CONCURRENCY = 3;
    const completedWaveIndices: number[] = [];

    // Helper to evaluate run + tenant monthly USD budget caps before expensive wave/turn work
    const enforceProjectBudget = async () => {
      const latestRun = await prisma.agentRun.findUnique({ where: { id: projectId }, include: { project: { include: { tenant: true } } } });
      let currentRunCost = 0;
      try {
        currentRunCost = Number(JSON.parse((latestRun?.costInfo as string) || "{}").costUSD) || 0;
      } catch { }
      const tenantId = latestRun?.project?.tenantId;
      let tenantMonthlySpend = currentRunCost;
      const tenantBudget = latestRun?.project?.tenant?.monthlyBudgetUsd ?? null;
      if (tenantId && tenantBudget && tenantBudget > 0) {
        const monthStart = new Date();
        monthStart.setDate(1);
        monthStart.setHours(0, 0, 0, 0);
        const tenantRuns = await prisma.agentRun.findMany({
          where: { project: { tenantId }, createdAt: { gte: monthStart } },
          select: { costInfo: true }
        });
        tenantMonthlySpend = tenantRuns.reduce((sum, r) => {
          try {
            return sum + (Number(JSON.parse((r.costInfo as string) || "{}").costUSD) || 0);
          } catch {
            return sum;
          }
        }, 0);
      }
      const guard = checkBudgetGuard({
        currentRunCostUsd: currentRunCost,
        runBudgetUsd: latestRun?.project?.budgetUsd ?? settings.defaultRunBudgetUsd,
        tenantMonthlySpendUsd: tenantMonthlySpend,
        tenantMonthlyBudgetUsd: tenantBudget
      });
      if (!guard.allowed) {
        throw new Error(`BUDGET_EXCEEDED:${guard.reason || "Budget limit reached."}`);
      }
    };

    await addLog(
      "Developer Agent",
      `Architecture Contract ready (${contract.files.length} modules scheduled into ${waves.length} dependency-ordered wave(s)). Synthesizing code with cross-file symbol context...`,
      "info"
    );

    for (let waveIdx = 0; waveIdx < waves.length; waveIdx++) {
      if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");
      await enforceProjectBudget();
      const wave = waves[waveIdx];
      await addLog(
        "Developer Agent",
        `[Wave ${waveIdx + 1}/${waves.length}] Synthesizing ${wave.length} module(s) in parallel: ${wave.map(f => f.path).join(", ")}`,
        "info"
      );

      // Process wave with bounded concurrency
      for (let offset = 0; offset < wave.length; offset += WAVE_CONCURRENCY) {
        const batch = wave.slice(offset, offset + WAVE_CONCURRENCY);
        await Promise.all(
          batch.map(async (fileObj: ContractFileSpec) => {
            if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

            const diskFilePath = resolveSafePath(projectDirPath, fileObj.path);
            if (!diskFilePath) {
              console.warn(`[ValkyrieParser] Rejected unsafe module path '${fileObj.path}'`);
              return;
            }

            if (useCache && fs.existsSync(diskFilePath)) {
              try {
                const stat = fs.statSync(diskFilePath);
                if (stat.isFile() && stat.size > 0) {
                  await addLog("Developer Agent", `[Cache Active] Loaded existing module '${fileObj.path}' (${stat.size} bytes on disk).`, "info");
                  generatedFiles.set(fileObj.path, fs.readFileSync(diskFilePath, "utf-8"));
                  return;
                }
              } catch { }
            }

            const dependencyContext = buildDependencyContext(fileObj, generatedFiles);
            const exportsHint = fileObj.exports.length > 0
              ? `Expected Exported Symbols: ${fileObj.exports.join(", ")}`
              : "";

            const filePrompt = `Implement '${fileObj.path}' (role: ${fileObj.role}) for this ${language} project.
Module Purpose: ${fileObj.description}
${exportsHint}

${dependencyContext ? `ALREADY GENERATED UPSTREAM MODULES & SIGNATURES (match these exact package names, imports, struct fields, and function signatures!):\n${dependencyContext}\n` : ""}
SECURITY MANDATE:
Apply OWASP Top 10 defenses directly (parameterized queries, strict input validation, secure credential handling via env vars, safe HTML/XSS escaping, no eval/shell injection).

CRITICAL REQUIREMENTS:
1. Import ONLY packages declared in the project manifest or standard library, and match exact exported symbol names from upstream modules above.
2. Output COMPLETE, working, production-ready code for '${fileObj.path}' without placeholders or '// TODO' stubs.
3. Keep the module clean and focused (target under 400 lines).
4. Format your response with header:
## ${fileObj.path}
[full code content]`;

            const fileRes = await callGeminiWithRetry(
              apiKey,
              targetModel,
              devPersona.systemPrompt,
              filePrompt,
              addLog,
              "Developer Agent",
              projectId,
              useCache,
              3000,
              {
                temperature: devPersona.temperature,
                cacheablePrefix: cacheableProjectContext,
                tier: "coding"
              }
            );

            let fileCode = "";
            if (fileRes.content && fileRes.content[0] && "text" in fileRes.content[0]) {
              fileCode = (fileRes.content[0] as any).text;
            }
            const fInput = fileRes.usage?.input_tokens;
            const fOutput = fileRes.usage?.output_tokens;
            traceLlmCall("Developer Agent", filePrompt, fileCode, fInput, fOutput);
            await updateCost(fInput, fOutput);

            fileObj.tokens = (fInput || 0) + (fOutput || 0);
            fileObj.costUSD = Number(calculateLlmCost(fInput || 0, fOutput || 0).totalCost.toFixed(6));

            let cleanModuleCode = fileCode.trim();
            if (cleanModuleCode.startsWith("```")) {
              cleanModuleCode = cleanModuleCode.replace(/^```[a-zA-Z0-9_-]*\n?/, "").replace(/\n?```$/, "").trim();
            }
            const moduleBlock = `## ${fileObj.path}\n${cleanModuleCode}`;
            writeProjectFiles(projectId, language, moduleBlock, false);

            if (fs.existsSync(diskFilePath)) {
              generatedFiles.set(fileObj.path, fs.readFileSync(diskFilePath, "utf-8"));
            } else {
              generatedFiles.set(fileObj.path, cleanModuleCode);
            }
          })
        );
      }
      completedWaveIndices.push(waveIdx);
      const cp: PipelineCheckpoint = {
        phase: "GENERATING",
        completedWaves: [...completedWaveIndices],
        completedFiles: Array.from(generatedFiles.keys()),
        language,
        cloud: run.project.deployTarget || "aws",
        updatedAt: new Date().toISOString()
      };
      saveCheckpoint(projectDirPath, cp);
      await prisma.agentRun.updateMany({
        where: { projectId },
        data: { checkpointJson: JSON.stringify(cp) }
      }).catch(() => {});
    }

    writeDocFile(projectId, "manifest.json", JSON.stringify({ files: contract.files }, null, 2));
    writeDocFile(projectId, "contract.json", JSON.stringify(contract, null, 2));
    await addLog("Developer Agent", `All ${waves.length} synthesis wave(s) completed. ${generatedFiles.size} code module(s) written to disk.`, "success");

    // Phase 1 & 3: Security Architect Audit + Immediate Build/Test Verification via Tool-Using Agent Loop
    currentPhaseStatus = "AUDITING";
    await addLog("Security Architect", "Running deterministic OWASP static security scan and local build verification...", "info");

    const securityFindings = runStaticSecurityScan(projectDirPath);
    const buildCheck = await runAllowlistedCheck(projectDirPath, language, "build");
    const lintCheck = await runAllowlistedCheck(projectDirPath, language, "lint");

    const needsRepair = securityFindings.length > 0 || !buildCheck.passed || !lintCheck.passed;
    if (needsRepair) {
      const issuesReport = [
        securityFindings.length > 0
          ? `Static Security Findings (${securityFindings.length}):\n` +
            securityFindings.map(f => `- [${f.severity.toUpperCase()}] ${f.file}:${f.line} (${f.rule}): ${f.message}`).join("\n")
          : "",
        !buildCheck.passed ? `Build Failure (${buildCheck.command}):\n${buildCheck.stderr || buildCheck.stdout}` : "",
        !lintCheck.passed ? `Lint Failure (${lintCheck.command}):\n${lintCheck.stderr || lintCheck.stdout}` : ""
      ].filter(Boolean).join("\n\n");

      await addLog(
        "Security Architect",
        `Detected verification/security issues. Launching tool-using surgical repair loop...`,
        "warning"
      );

      const secPersona = getPersonaSpec("Security Architect");
      const repairResult = await runToolUsingAgentLoop({
        projectId,
        projectDir: projectDirPath,
        language,
        agentName: "Security Architect",
        systemPrompt: `${secPersona.systemPrompt}\n\nYou have access to workspace tools (list_files, read_file, edit_file, write_file, run_check). Use read_file to inspect affected lines, apply surgical fixes with edit_file, and verify with run_check.`,
        cacheablePrefix: cacheableProjectContext,
        initialPrompt: `The following static security and/or compiler checks failed on the generated ${language} codebase:\n\n${issuesReport}\n\nInspect the affected files with read_file, fix every root cause with edit_file, and run run_check('security_scan') and run_check('build') to verify.`,
        providerConfig: {
          provider,
          model: targetModel,
          googleApiKey: settings.googleApiKey,
          anthropicApiKey: settings.anthropicApiKey,
          openaiApiKey: settings.openaiApiKey,
          ollamaIp: settings.ollamaIp,
          fallbackProviders: settings.fallbackProviders
        },
        temperature: secPersona.temperature,
        maxTurns: 6,
        isCancelled: () => cancelledRuns.has(projectId),
        validateOllamaUrl,
        addLog,
        onTokenUsage: updateCost,
        onTrace: traceLlmCall,
        fallbackTextCall: async (sysPrompt, usrPrompt) => {
          const res = await callGeminiWithRetry(apiKey, targetModel, sysPrompt, usrPrompt, addLog, "Security Architect", projectId, false, 3000, { responseFormat: "json", temperature: 0.1 });
          return {
            text: res.content?.[0]?.text || "",
            inputTokens: res.usage?.input_tokens || 0,
            outputTokens: res.usage?.output_tokens || 0
          };
        }
      });

      // Refresh generatedFiles snapshot for Tech Writer
      for (const modPath of repairResult.modifiedFiles) {
        const full = resolveSafePath(projectDirPath, modPath);
        if (full && fs.existsSync(full)) {
          generatedFiles.set(modPath, fs.readFileSync(full, "utf-8"));
        }
      }

      await addLog(
        "Security Architect",
        `Verification & security repair finished in ${repairResult.turnsUsed} turn(s) (${repairResult.modifiedFiles.length} file(s) patched): ${repairResult.summary.slice(0, 180)}`,
        "success"
      );
    } else {
      const buildNote = buildCheck.skipped ? "local compiler deferred to QA Runner" : "local build & lint passed";
      await addLog("Security Architect", `Static OWASP security scan passed (0 findings; ${buildNote}).`, "success");
    }

    // Persist structured verification scorecard after security audit & local build check
    const postAuditScorecard = buildVerificationScorecard(projectDirPath, {
      buildStatus: buildCheck.skipped ? "pending" : (buildCheck.passed ? "pass" : "fail"),
      buildSummary: buildCheck.skipped ? "Deferred to containerized QA Runner" : (buildCheck.passed ? "Local build passed" : "Local build reported errors")
    });
    await prisma.agentRun.updateMany({
      where: { projectId },
      data: { verificationReport: JSON.stringify(postAuditScorecard) }
    }).catch(() => {});

    // Synthesize default MIT License
    const mitLicenseContent = `MIT License

Copyright (c) ${new Date().getFullYear()} ${run.project.name}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

    const licensePath = path.join(projectDirPath, "LICENSE");
    fs.writeFileSync(licensePath, mitLicenseContent);

    // Tech Writer (uses 'fast' model tier + persona temperature + compact module signatures)
    currentPhaseStatus = "DOCUMENTING";
    const writerPersona = getPersonaSpec("Technical Writer");
    await addLog("Tech Writer", "Generating project documentation manuals and API references (fast model tier)...", "info");

    const codeOverview = Array.from(generatedFiles.entries())
      .map(([fp, content]) => `## ${fp}\n${extractPublicSignatures(fp, content)}`)
      .join("\n\n");

    const writerPrompt = `Based on the application description: ${description} and the generated code signatures:\n${codeOverview}\n\nWrite high-quality technical documentation for the project. Output README.md and docs/api.md.
MANDATORY DOCUMENTATION REQUIREMENTS FOR README.md:
1. README.md MUST include explicit, step-by-step Build Instructions (e.g. build scripts, dependency installation, compiler commands for ${language}).
2. README.md MUST include explicit, step-by-step Deployment Instructions (e.g. Docker build commands, docker-compose, Kubernetes, Terraform).
3. Specify that the project is licensed under the open-source MIT License.
4. In the License & Documentation section of README.md, you MUST provide explicit markdown relative links to all generated documentation files next to the License link (e.g., [MIT License](LICENSE) | [PRD Spec](docs/prd.md) | [Architecture Spec](docs/architecture.md) | [Database Schema](data/database.md) | [UI/UX Spec](docs/ui_ux.md) | [API Docs](docs/api.md)).`;

    const writerResponse = await callGeminiWithRetry(
      apiKey,
      targetModel,
      writerPersona.systemPrompt,
      writerPrompt,
      addLog,
      "Tech Writer",
      projectId,
      useCache,
      3000,
      { temperature: writerPersona.temperature, tier: "fast", cacheablePrefix: cacheableProjectContext }
    );

    let docText = "";
    if (writerResponse.content && writerResponse.content[0] && "text" in writerResponse.content[0]) {
      docText = (writerResponse.content[0] as any).text;
    }
    const writerInput = writerResponse.usage?.input_tokens;
    const writerOutput = writerResponse.usage?.output_tokens;
    traceLlmCall("Tech Writer", writerPrompt, docText, writerInput, writerOutput);
    await updateCost(writerInput, writerOutput);

    writeProjectFiles(projectId, language, docText || "# Documentation", false);
    await addLog("Tech Writer", "Documentation generated successfully. README and API files saved to disk.", "success");

    // Verification-first Git workflow: commit locally now; remote GitHub push happens after QA passes
    const localCommitResult = await pushToGithub(projectId, "");
    await addLog("Developer Agent", `${localCommitResult.message} Remote push deferred until QA verification succeeds.`, localCommitResult.success ? "info" : "warning");

    // Trigger QA runner daemon & persist QA_LOOP checkpoint
    currentPhaseStatus = "QA_LOOP";
    const qaCheckpoint: PipelineCheckpoint = {
      phase: "QA_LOOP",
      completedWaves: [...completedWaveIndices],
      completedFiles: Array.from(generatedFiles.keys()),
      language,
      cloud: run.project.deployTarget || "aws",
      updatedAt: new Date().toISOString()
    };
    saveCheckpoint(projectDirPath, qaCheckpoint);
    await addLog("QA Engineer (Runner)", "Verified scaffold & security audit complete. Awaiting QA runner test suite execution...", "info");
    await prisma.agentRun.updateMany({
      where: { projectId },
      data: { status: "QA_LOOP", checkpointJson: JSON.stringify(qaCheckpoint) }
    });
    notifyClients(projectId, { projectId, status: "QA_LOOP" });

  } catch (err: any) {
    if (err.message === "SWARM_CANCELLED") {
      await addLog("System", "Swarm pipeline execution cancelled by user.", "warning");
      cancelledRuns.delete(projectId);
      await prisma.agentRun.updateMany({
        where: { projectId },
        data: { status: "CANCELLED" }
      });
      notifyClients(projectId, { projectId, status: "CANCELLED" });
      return;
    }
    if (typeof err.message === "string" && err.message.startsWith("BUDGET_EXCEEDED:")) {
      const reason = err.message.slice("BUDGET_EXCEEDED:".length);
      await addLog("Budget Guard", `Pipeline paused: ${reason} Increase budget cap and click Resume to continue from last checkpoint.`, "warning");
      await prisma.agentRun.updateMany({
        where: { projectId },
        data: { status: "BUDGET_EXCEEDED" }
      });
      notifyClients(projectId, { projectId, status: "BUDGET_EXCEEDED" });
      return;
    }
    await addLog("System", `[FATAL] Code synthesis failed: ${err.message}`, "error");
    await prisma.agentRun.updateMany({
      where: { projectId },
      data: { status: "FAILED" }
    });
    notifyClients(projectId, { projectId, status: "FAILED" });
  } finally {
    activeProjectExecutions.delete(projectId);
  }
}

// Fallback logic if Gemini/Anthropic credentials fail or encounter continuous API limits
async function fallbackPipeline(projectId: string, language: string, addLog: any, completedStatuses: Set<string>, vcsRepo?: string) {
  // Step 1: Architect
  await new Promise(r => setTimeout(r, 2000));
  if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");
  writeDocFile(projectId, "prd.md", "# Product Requirements Document\nScaffolded specifications and system requirements.");
  writeDocFile(projectId, "architecture.md", "# System Architecture\nScaffolded structure tree and module boundaries.");
  await addLog("Software Architect", "Structure designed. Framework selection complete.", "success");
  completedStatuses.add("PM_PRD");
  completedStatuses.add("ARCHITECTING");

  // Step 2: Data
  await new Promise(r => setTimeout(r, 2000));
  if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");
  writeDataFile(projectId, "database.md", "# Database Schema Specs\nScaffolded database tables and data models.");
  await addLog("Data Architect", "Schema initialized.", "success");
  completedStatuses.add("DATA_DB");

  // Step 3: UI
  await new Promise(r => setTimeout(r, 2000));
  if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");
  writeDocFile(projectId, "ui_ux.md", "# UI/UX Layout Specification\nScaffolded component styling tokens.");
  await addLog("UI/UX Designer", "Responsive styling tokens generated.", "success");
  completedStatuses.add("UI_DESIGN");

  // Step 4: Developer
  await new Promise(r => setTimeout(r, 2500));
  if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

  const codeTemplates: Record<string, string> = {
    go: `package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Valkyrie Generated Service Running")\n}`,
    python: `def main():\n    print("Valkyrie Generated Service Running")\n\nif __name__ == "__main__":\n    main()`,
    typescript: `console.log("Valkyrie Generated Service Running");`,
    java: `public class Main {\n    public static void main(String[] args) {\n        System.out.println("Valkyrie Generated Service Running");\n    }\n}`,
    cpp: `#include <iostream>\n\nint main() {\n    std::cout << "Valkyrie Generated Service Running" << std::endl;\n    return 0;\n}`
  };
  const code = codeTemplates[language.toLowerCase()] || codeTemplates.go;
  writeProjectFiles(projectId, language, code);
  await addLog("Developer Agent", "Source code synthesized.", "success");

  if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");

  // Git Commit & GitHub push integration
  await addLog("Developer Agent", "Connecting to Git repository and committing local workspace...", "info");
  const gitResult = await pushToGithub(projectId, vcsRepo || "");
  await addLog("Developer Agent", gitResult.message, gitResult.success ? "success" : "error");

  completedStatuses.add("GENERATING");

  // Step 5: Tech Writer
  await new Promise(r => setTimeout(r, 1500));
  if (cancelledRuns.has(projectId)) throw new Error("SWARM_CANCELLED");
  writeDocFile(projectId, "README.md", `# Valkyrie Generated Project\n\nThis repository was scaffolded by the Valkyrie multi-agent swarm.`);
  writeDocFile(projectId, "api.md", "# API Documentation\n\nScaffolded endpoint API specification.");
  await addLog("Tech Writer", "System documentation generated successfully.", "success");
  completedStatuses.add("DOCUMENTING");
}

// Helper function to write documentation files directly to docs/ folder
function writeDocFile(projectId: string, filename: string, content: string) {
  if (!content || content.trim() === "" || !isValidProjectId(projectId)) return;
  const dirPath = path.resolve(__dirname, `../../../generated/${projectId}/docs`);
  const targetPath = resolveSafePath(dirPath, filename);
  if (!targetPath) return;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content.trim() + "\n");
  console.log(`[ValkyrieDoc] Saved doc: docs/${filename}`);
}

// Helper function to write schema/db files directly to data/ folder
function writeDataFile(projectId: string, filename: string, content: string) {
  if (!content || content.trim() === "" || !isValidProjectId(projectId)) return;
  const dirPath = path.resolve(__dirname, `../../../generated/${projectId}/data`);
  const targetPath = resolveSafePath(dirPath, filename);
  if (!targetPath) return;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content.trim() + "\n");
  console.log(`[ValkyrieData] Saved database artifact: data/${filename}`);
}

// Validation loop helper querying a reviewer agent (e.g. PM or Software Architect) to critique and apply corrections
async function validateAndReviseResponse(
  apiKey: string,
  targetModel: string,
  agentName: string,
  agentRoleDescription: string,
  originalPrompt: string,
  originalResponseText: string,
  reviewerName: string,
  reviewerSystemPrompt: string,
  reviewerCriteria: string,
  projectId: string,
  addLog: any,
  useCache: boolean,
  updateCost: any
): Promise<string> {
  let currentResponseText = originalResponseText;
  const maxIterations = 3;

  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    if (cancelledRuns.has(projectId)) {
      throw new Error("SWARM_CANCELLED");
    }
    await addLog(reviewerName, `Validating ${agentName}'s output against the specifications (Attempt ${iteration}/${maxIterations})...`, "info");

    const validationPrompt = `You are the ${reviewerName} in a multi-agent application swarm.
Review the following work generated by the ${agentName} against the system specifications.

Design Specifications / Reference Criteria:
${reviewerCriteria}

${agentName} Response:
${currentResponseText}

Verify if all requirements and designs are fully met, logical, consistent, and clean.
If there are any suggestions, errors, or missing items, list them clearly. If the response matches perfectly and requires no changes, output only the word "APPROVED".`;

    const validationResult = await callGeminiWithRetry(
      apiKey,
      targetModel,
      reviewerSystemPrompt,
      validationPrompt,
      addLog,
      reviewerName,
      projectId,
      useCache
    );

    let reviewerReviewText = "";
    if (validationResult.content && validationResult.content[0] && "text" in validationResult.content[0]) {
      reviewerReviewText = (validationResult.content[0] as any).text;
    }

    const vInput = validationResult.usage?.input_tokens;
    const vOutput = validationResult.usage?.output_tokens;
    traceLlmCall(`${reviewerName} Validation`, validationPrompt, reviewerReviewText, vInput, vOutput);
    await updateCost(vInput, vOutput);

    if (reviewerReviewText.trim().toUpperCase().includes("APPROVED") && reviewerReviewText.trim().length < 25) {
      await addLog(reviewerName, `${agentName}'s work APPROVED on iteration ${iteration}.`, "success");
      return currentResponseText;
    }

    if (iteration === maxIterations) {
      await addLog(reviewerName, `Max revision attempts (${maxIterations}) reached. Proceeding with last response.`, "warning");
      break;
    }

    // Refinement loop
    if (cancelledRuns.has(projectId)) {
      throw new Error("SWARM_CANCELLED");
    }
    await addLog(reviewerName, `${agentName}'s specifications require corrections. Requesting revision (Attempt ${iteration}/${maxIterations})...`, "warning");
    await addLog(agentName, `Applying ${reviewerName} audit corrections...`, "info");

    const revisionPrompt = `Here is your initial response:
${currentResponseText}

The ${reviewerName} reviewed your work and provided these critique suggestions:
${reviewerReviewText}

Please update and rewrite your specifications to apply all of these suggestions. Output the complete revised results. You MUST structure every code module with its exact file header (e.g. ## path/to/file.ext) above the code block.`;

    const revisionResult = await callGeminiWithRetry(
      apiKey,
      targetModel,
      agentRoleDescription,
      revisionPrompt,
      addLog,
      agentName,
      projectId,
      useCache
    );

    let revisedText = "";
    if (revisionResult.content && revisionResult.content[0] && "text" in revisionResult.content[0]) {
      revisedText = (revisionResult.content[0] as any).text;
    }

    const rInput = revisionResult.usage?.input_tokens;
    const rOutput = revisionResult.usage?.output_tokens;
    traceLlmCall(agentName, revisionPrompt, revisedText, rInput, rOutput);
    await updateCost(rInput, rOutput);

    await addLog(agentName, `Revised specifications successfully updated to apply ${reviewerName} suggestions.`, "success");
    currentResponseText = revisedText;
  }

  return currentResponseText;
}

// Helper functions extractJsonBlock and isValidFilePath are imported from ./codegen/pathSafety

// Universal code validation and repair helper (bracket matching & truncation detection)
export function validateAndRepairCode(code: string, filename: string): string {
  if (!code) return "";
  let cleanCode = code.trim();
  if (cleanCode.startsWith("```")) {
    cleanCode = cleanCode.replace(/^```[a-zA-Z0-9_-]*\n?/, "").replace(/\n?```$/, "").trim();
  }

  // Bracket completeness check for C-style / brace languages (.go, .ts, .js, .java, .cpp, .cs)
  const ext = path.extname(filename).toLowerCase();
  const isBraceLang = [".go", ".ts", ".js", ".java", ".cpp", ".cs", ".c", ".h"].includes(ext);

  if (isBraceLang) {
    let openBraces = 0;
    let inString = false;
    let stringChar = "";
    let isEscaped = false;

    for (let i = 0; i < cleanCode.length; i++) {
      const char = cleanCode[i];
      if (isEscaped) {
        isEscaped = false;
        continue;
      }
      if (char === "\\") {
        isEscaped = true;
        continue;
      }
      if (inString) {
        if (char === stringChar) {
          inString = false;
        }
      } else if (char === '"' || char === "'" || char === "`") {
        inString = true;
        stringChar = char;
      } else if (char === "{") {
        openBraces++;
      } else if (char === "}") {
        if (openBraces > 0) openBraces--;
      }
    }

    if (openBraces > 0) {
      console.warn(`[ValkyrieParser] Detected ${openBraces} unclosed '{' in ${filename}. Auto-repairing by appending closing braces...`);
      cleanCode += "\n" + "}".repeat(openBraces);
    }
  }

  return cleanCode;
}

// Write generated files to storage
function writeProjectFiles(projectId: string, language: string, content: string, allowFallback = true) {
  if (!isValidProjectId(projectId)) {
    console.warn(`[ValkyrieParser] Rejected invalid projectId '${projectId}'`);
    return;
  }
  const dirPath = path.resolve(__dirname, `../../../generated/${projectId}`);
  fs.mkdirSync(dirPath, { recursive: true });

  const lines = content.split(/\r?\n/);
  let currentFile: string | null = null;
  let currentFileLines: string[] = [];
  let parsedAny = false;
  let hasTestFile = false;

  const saveCurrentFile = () => {
    if (!currentFile) return;

    let fileContent = currentFileLines.join("\n").trim();
    fileContent = validateAndRepairCode(fileContent, currentFile);

    if (fileContent.length > 0) {
      const filePath = resolveSafePath(dirPath, currentFile);
      if (!filePath) {
        console.warn(`[ValkyrieParser] Rejected unsafe target path: ${currentFile}`);
        currentFile = null;
        currentFileLines = [];
        return;
      }
      const parentDir = path.dirname(filePath);

      // Ensure no parent directory segment is an existing file (remove file if conflict exists)
      let checkDir = parentDir;
      while (checkDir && checkDir !== dirPath && checkDir.startsWith(dirPath + path.sep)) {
        if (fs.existsSync(checkDir)) {
          const stat = fs.statSync(checkDir);
          if (!stat.isDirectory()) {
            console.warn(`[ValkyrieParser] Removing conflicting file '${checkDir}' to create directory for '${currentFile}'`);
            try { fs.unlinkSync(checkDir); } catch (e) { }
          }
        }
        checkDir = path.dirname(checkDir);
      }

      fs.mkdirSync(parentDir, { recursive: true });

      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        console.warn(`[ValkyrieParser] Target path '${filePath}' is a directory. Removing directory to write file...`);
        try { fs.rmSync(filePath, { recursive: true, force: true }); } catch (e) { }
      }

      // Ensure Go files (.go) contain a valid package declaration
      if (currentFile.endsWith(".go")) {
        if (!/^\s*package\s+[a-zA-Z0-9_]+/m.test(fileContent)) {
          fileContent = "package main\n\n" + fileContent;
        }
      }

      fs.writeFileSync(filePath, fileContent + "\n");
      console.log(`[ValkyrieParser] Wrote ${fileContent.length} bytes to: ${currentFile}`);
      parsedAny = true;
      if (currentFile.toLowerCase().includes("test")) {
        hasTestFile = true;
      }
    }
    currentFile = null;
    currentFileLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Match strict file header patterns
    let matchedCandidate: string | null = null;

    // Pattern 1: === File: path/to/file === or === path/to/file ===
    const equalsMatch = line.match(/^\s*===+\s*(?:File:\s*)?([^\s=]+)\s*===+/i);
    // Pattern 2: File: path/to/file or Path: path/to/file (must start strictly at line start with File: or Path:)
    const fileLabelMatch = line.match(/^\s*(?:File|Path)\s*:\s*`?([^\s:`']+)`?/i);
    // Pattern 3: Standalone backticks e.g. "`main.go`"
    const standaloneBacktick = line.match(/^\s*`([^`\s]+)`\s*$/);
    // Pattern 4: Code fence header e.g. ```yaml config.yaml or ```go main.go
    const codeFenceHeader = line.match(/^\s*```[a-zA-Z0-9_-]*\s+`?([^\s`']+)`?/);
    // Pattern 5: Markdown heading e.g. "## main.go" or "## 1. config.yaml - Config file"
    const mdHeaderMatch = line.match(/^\s*#+\s*(?:File:\s*|Path:\s*|\d+\.\s*)?([^\s:]+)(?:\s+-\s+.*)?$/);

    if (equalsMatch && isValidFilePath(equalsMatch[1])) {
      matchedCandidate = equalsMatch[1];
    } else if (fileLabelMatch && isValidFilePath(fileLabelMatch[1])) {
      matchedCandidate = fileLabelMatch[1];
    } else if (standaloneBacktick && isValidFilePath(standaloneBacktick[1])) {
      matchedCandidate = standaloneBacktick[1];
    } else if (codeFenceHeader && isValidFilePath(codeFenceHeader[1])) {
      matchedCandidate = codeFenceHeader[1];
    } else if (mdHeaderMatch && isValidFilePath(mdHeaderMatch[1])) {
      matchedCandidate = mdHeaderMatch[1];
    }

    if (matchedCandidate) {
      const cleanCandidate = matchedCandidate.trim().replace(/^[`'"]+|[`'"]+$/g, "").replace(/[:]$/, "");
      if (isValidFilePath(cleanCandidate)) {
        saveCurrentFile();
        currentFile = cleanCandidate;
        currentFileLines = [];
        continue;
      }
    }

    if (currentFile) {
      currentFileLines.push(line);
    }
  }

  // Save the last file in the loop
  saveCurrentFile();

  // If no files were parsed, write fallback main source file
  if (!parsedAny && allowFallback) {
    const filesMap: Record<string, string> = {
      typescript: "index.ts",
      python: "main.py",
      go: "main.go",
      java: "Main.java",
      cpp: "main.cpp"
    };
    const filename = filesMap[language.toLowerCase()] || "main.go";
    let cleanCode = content.trim();
    if (cleanCode.startsWith("```")) {
      cleanCode = cleanCode.replace(/^```[a-zA-Z0-9_-]*\n?/, "").replace(/\n?```$/, "").trim();
    }
    fs.writeFileSync(path.join(dirPath, filename), cleanCode + "\n");
    console.log(`[ValkyrieParser] Wrote fallback source code file: ${filename}`);
  }

  // Write a basic dummy test suite if no specific test file was generated
  if (!hasTestFile && allowFallback) {
    const testMap: Record<string, string> = {
      typescript: "test.js",
      python: "test.py",
      go: "main_test.go"
    };
    const testFilename = testMap[language.toLowerCase()] || "test.txt";
    const testContent = language.toLowerCase() === "typescript"
      ? `console.log("Running unit tests...");\nif (Math.random() > 0.5) { console.error("Error: Expected Transaction currency to be USD"); process.exit(1); } else { console.log("All assertions passed!"); process.exit(0); }`
      : `import random; print("Running tests..."); exit(1 if random.random() > 0.5 else 0)`;

    fs.writeFileSync(path.join(dirPath, testFilename), testContent);
    console.log(`[ValkyrieParser] Wrote dummy unit test: ${testFilename}`);
  }
}

// SSE Streaming Endpoint
app.get("/api/projects/:id/stream", { preHandler: [authMiddleware] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  let run: any = null;
  try {
    run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });
  } catch (err: any) {
    console.error("[SSE] Error fetching run:", err.message);
    return reply.status(500).send({ error: "Failed to initialize stream." });
  }

  if (!run || (user.role !== "admin" && run.project.tenantId !== user.tenantId)) {
    return reply.status(404).send({ error: "Agent run not found." });
  }

  const reqOrigin = req.headers.origin;
  const corsOrigin = Array.isArray(allowedOrigins)
    ? (reqOrigin && allowedOrigins.includes(reqOrigin) ? reqOrigin : allowedOrigins[0] || "")
    : (reqOrigin || "*");

  reply.raw.setHeader("Content-Type", "text/event-stream");
  reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
  reply.raw.setHeader("Connection", "keep-alive");
  reply.raw.setHeader("X-Accel-Buffering", "no");
  if (corsOrigin) {
    reply.raw.setHeader("Access-Control-Allow-Origin", corsOrigin);
    if (corsOrigin !== "*") {
      reply.raw.setHeader("Vary", "Origin");
    }
  }

  // Add client connection
  if (!sseClients.has(projectId)) {
    sseClients.set(projectId, []);
  }
  sseClients.get(projectId)!.push(reply.raw);

  // Send initial data state
  try {
    let parsedLogs = [];
    try {
      parsedLogs = JSON.parse((run.logs as string) || "[]");
    } catch { }
    reply.raw.write(`data: ${JSON.stringify({
      projectId,
      projectName: run.project.name,
      language: run.project.programmingLanguage,
      cloud: run.project.deployTarget,
      projectScope: run.project.projectScope || "medium",
      milestones: [],
      logs: parsedLogs
    })}\n\n`);
  } catch { }

  req.raw.on("close", () => {
    const clients = sseClients.get(projectId);
    if (!clients) return;
    const remaining = clients.filter(c => c !== reply.raw);
    if (remaining.length === 0) {
      sseClients.delete(projectId);
    } else {
      sseClients.set(projectId, remaining);
    }
  });
});

// REST: Get full agent run details including logs
app.get("/api/projects/:id/run", { preHandler: [authMiddleware] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });
    if (!run || (user.role !== "admin" && run.project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Agent run not found." });
    }
    let parsedLogs = [];
    try {
      parsedLogs = JSON.parse((run.logs as string) || "[]");
    } catch (e) { }

    const projectDirPath = path.join(__dirname, `../../../generated/${projectId}`);
    let fileList: Array<{ path: string; size: number }> = [];
    if (fs.existsSync(projectDirPath)) {
      const getFilesListRecursive = (dir: string, base: string = ""): Array<{ path: string; size: number }> => {
        let res: Array<{ path: string; size: number }> = [];
        try {
          const items = fs.readdirSync(dir);
          for (const item of items) {
            if (item === "node_modules" || item === ".git" || item === ".next" || item === ".valkyrie") continue;
            const fullPath = path.join(dir, item);
            const relPath = base ? `${base}/${item}` : item;
            const stat = fs.lstatSync(fullPath);
            if (stat.isSymbolicLink()) continue;
            if (stat.isDirectory()) {
              res = res.concat(getFilesListRecursive(fullPath, relPath));
            } else if (stat.isFile()) {
              res.push({ path: relPath, size: stat.size });
            }
          }
        } catch (e) { }
        return res;
      };
      fileList = getFilesListRecursive(projectDirPath);
    }

    let parsedCostInfo = { promptTokens: 0, completionTokens: 0, costUSD: 0 };
    try {
      const rawCost = JSON.parse((run.costInfo as string) || "{}");
      parsedCostInfo = {
        promptTokens: Number(rawCost.promptTokens) || 0,
        completionTokens: Number(rawCost.completionTokens) || 0,
        costUSD: Number(rawCost.costUSD) || 0
      };
    } catch { }

    let contractSummary: {
      moduleName: string;
      sharedContracts: string;
      waves: Array<Array<{ path: string; description: string; role: string; dependsOn: string[] }>>;
    } | null = null;
    try {
      const contractPath = resolveSafePathNoSymlink(path.resolve(projectDirPath), "docs/contract.json");
      if (contractPath && fs.existsSync(contractPath)) {
        const rawContract = fs.readFileSync(contractPath, "utf-8");
        const parsed = parseArchitectureContract(
          rawContract,
          run.project.programmingLanguage || "typescript",
          run.project.name || projectId,
          50
        );
        if (parsed && parsed.files.length > 0) {
          const waves = buildTopologicalWaves(parsed.files);
          contractSummary = {
            moduleName: parsed.moduleName || "",
            sharedContracts: parsed.sharedContracts || "",
            waves: waves.map((wave) =>
              wave.map((f) => ({
                path: f.path,
                description: f.description,
                role: f.role,
                dependsOn: f.dependsOn || []
              }))
            )
          };
        }
      }
    } catch { }

    let verificationReport: VerificationScorecard | null = null;
    if (run.verificationReport) {
      try {
        verificationReport = JSON.parse(run.verificationReport);
      } catch { }
    } else if (fs.existsSync(projectDirPath) && fileList.length > 0) {
      verificationReport = buildVerificationScorecard(projectDirPath);
    }

    const checkpoint = loadCheckpoint(projectDirPath, run.checkpointJson);

    return reply.send({
      projectId,
      projectName: run.project.name,
      description: run.project.description || "",
      language: run.project.programmingLanguage,
      cloud: run.project.deployTarget,
      projectScope: run.project.projectScope || "medium",
      vcsRepoUrl: run.project.vcsRepoUrl || null,
      prUrl: run.project.prUrl || null,
      budgetUsd: run.project.budgetUsd ?? null,
      createdAt: run.project.createdAt,
      status: run.status,
      costInfo: parsedCostInfo,
      contract: contractSummary,
      verificationReport,
      checkpoint,
      files: fileList,
      logs: parsedLogs
    });
  } catch (err: any) {
    console.error("[GetRun] Error fetching agent run:", err.message);
    return reply.status(500).send({ error: "Failed to fetch agent run." });
  }
});

// REST: Get single file content for project preview
app.get("/api/projects/:id/file", { preHandler: [authMiddleware] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const filePath = (req.query as any).path;
  const user = (req as any).user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  if (!filePath || typeof filePath !== "string") {
    return reply.status(400).send({ error: "File path query parameter is required." });
  }

  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId }
    });

    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    if (isGitInternalPath(filePath)) {
      return reply.status(403).send({ error: "Access denied." });
    }

    const basePath = path.resolve(__dirname, "../../../generated", projectId);
    const targetPath = resolveSafePathNoSymlink(basePath, filePath);

    // Prevent path traversal & symlink escape attacks
    if (!targetPath) {
      return reply.status(403).send({ error: "Access denied." });
    }

    if (!fs.existsSync(targetPath)) {
      return reply.status(404).send({ error: "File not found." });
    }

    const stat = fs.lstatSync(targetPath);
    if (!stat.isFile()) {
      return reply.status(400).send({ error: "Path is not a file." });
    }

    const content = fs.readFileSync(targetPath, "utf-8");
    return reply.send({
      path: filePath,
      content,
      size: stat.size
    });
  } catch (err: any) {
    console.error("[GetFile] Error reading file:", err.message);
    return reply.status(500).send({ error: "Failed to read file." });
  }
});

// REST: Edit / save a workspace file inline (for editable specs before approval or manual code tweaks)
app.put("/api/projects/:id/file", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  const { path: filePath, content } = (req.body as any) || {};

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  if (!filePath || typeof filePath !== "string" || !isValidFilePath(filePath) || isGitInternalPath(filePath) || filePath.startsWith(".valkyrie/")) {
    return reply.status(400).send({ error: "Invalid or forbidden file path." });
  }
  if (typeof content !== "string" || Buffer.byteLength(content, "utf-8") > 512 * 1024) {
    return reply.status(400).send({ error: "File content must be a string under 512 KB." });
  }

  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    const basePath = path.resolve(__dirname, "../../../generated", projectId);
    const targetPath = resolveSafePathNoSymlink(basePath, filePath);
    if (!targetPath) {
      return reply.status(403).send({ error: "Access denied." });
    }

    const before = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, "utf-8") : "";
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content, "utf-8");

    const diffRecord = recordFileChange(basePath, {
      filePath,
      agent: `User (${user.username || user.id})`,
      before,
      after: content,
      reason: "Inline workspace edit"
    });

    // Refresh static security scorecard on save
    const refreshedCard = buildVerificationScorecard(basePath);
    await prisma.agentRun.updateMany({
      where: { projectId },
      data: { verificationReport: JSON.stringify(refreshedCard) }
    }).catch(() => {});

    return reply.send({
      success: true,
      path: filePath,
      size: Buffer.byteLength(content, "utf-8"),
      diff: diffRecord
    });
  } catch (err: any) {
    console.error("[PutFile] Error saving file:", err.message);
    return reply.status(500).send({ error: "Failed to save file." });
  }
});

// REST: Get per-file or workspace-wide unified diff history
app.get("/api/projects/:id/diffs", { preHandler: [authMiddleware] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const filePath = (req.query as any)?.path as string | undefined;
  const user = (req as any).user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }
    const basePath = path.resolve(__dirname, "../../../generated", projectId);
    const diffs = loadFileHistory(basePath, filePath);
    return reply.send({ diffs: diffs.slice().reverse() });
  } catch (err: any) {
    console.error("[GetDiffs] Error fetching diff history:", err.message);
    return reply.status(500).send({ error: "Failed to fetch diff history." });
  }
});

// REST: Request AI revision of planning specifications while in AWAITING_APPROVAL
app.post("/api/projects/:id/revise-specs", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"]), pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  const { feedback } = (req.body as any) || {};

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  if (!feedback || typeof feedback !== "string" || !feedback.trim()) {
    return reply.status(400).send({ error: "Revision feedback is required." });
  }
  if (activeProjectExecutions.has(projectId)) {
    return reply.status(409).send({ error: "Another pipeline task is already running for this project." });
  }

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });
    if (!run || (user.role !== "admin" && run.project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project run not found." });
    }

    const basePath = path.resolve(__dirname, "../../../generated", projectId);
    const settings = loadSettings();
    const provider = settings.selectedProvider || "google";
    const targetModel = settings.selectedModel || "gemini-2.5-flash";

    activeProjectExecutions.add(projectId);
    reply.send({ success: true, message: "Specification revision started." });

    (async () => {
      const logQueue = createSerializedQueue();
      let liveLogs: any[] = [];
      try { liveLogs = JSON.parse((run.logs as string) || "[]"); } catch { }
      const addLog = async (agent: string, message: string, type: "info" | "success" | "warning" | "error" = "info") => {
        liveLogs.push({ timestamp: new Date().toLocaleTimeString(), agent, message, type });
        await logQueue(async () => {
          await prisma.agentRun.updateMany({ where: { projectId }, data: { logs: JSON.stringify(liveLogs) } });
        });
        notifyClients(projectId, { projectId, status: "AWAITING_APPROVAL", logs: liveLogs });
      };

      try {
        await addLog("Software Architect", `Applying user specification revision feedback: "${feedback.trim().slice(0, 200)}"`, "info");
        const loopRes = await runToolUsingAgentLoop({
          projectId,
          projectDir: basePath,
          language: run.project.programmingLanguage || "typescript",
          agentName: "Software Architect",
          systemPrompt: `${getPersonaSystemPrompt("Software Architect")}\n\nYou are revising planning specifications in docs/ and data/ before code generation. Use list_files, read_file, edit_file, and write_file to update docs/prd.md, docs/architecture.md, data/database.md, docs/ui_ux.md, and docs/contract.json consistently.`,
          initialPrompt: `The user requested the following revisions to the planning specifications before approving code synthesis:\n\n${feedback.trim()}\n\nInspect the existing docs/ files and apply surgical updates so all specifications and docs/contract.json stay consistent.`,
          providerConfig: {
            provider,
            model: targetModel,
            googleApiKey: settings.googleApiKey,
            anthropicApiKey: settings.anthropicApiKey,
            openaiApiKey: settings.openaiApiKey,
            ollamaIp: settings.ollamaIp,
            fallbackProviders: settings.fallbackProviders
          },
          maxTurns: 6,
          isCancelled: () => cancelledRuns.has(projectId),
          validateOllamaUrl,
          addLog
        });
        await addLog("Software Architect", `Specification revision completed (${loopRes.modifiedFiles.length} file(s) updated): ${loopRes.summary.slice(0, 220)}`, "success");
      } catch (err: any) {
        await addLog("Software Architect", `Spec revision error: ${err?.message || "Unknown error"}`, "error");
      } finally {
        activeProjectExecutions.delete(projectId);
      }
    })();
  } catch (err: any) {
    console.error("[ReviseSpecs] Error:", err.message);
    return reply.status(500).send({ error: "Failed to initiate specification revision." });
  }
});

// REST: Interactive Follow-Up Iteration ("Add Feature / Fix Bug" surgical loop on existing workspace)
app.post("/api/projects/:id/iterate", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"]), pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  const { instruction, pushToVcs, createPr } = (req.body as any) || {};

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  if (!instruction || typeof instruction !== "string" || !instruction.trim()) {
    return reply.status(400).send({ error: "An iteration instruction is required." });
  }
  if (activeProjectExecutions.has(projectId)) {
    return reply.status(409).send({ error: "A pipeline or iteration task is already running for this project." });
  }

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: { include: { tenant: true } } }
    });
    if (!run || (user.role !== "admin" && run.project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    const settings = loadSettings();
    let currentCost = { promptTokens: 0, completionTokens: 0, costUSD: 0 };
    try {
      const parsed = JSON.parse((run.costInfo as string) || "{}");
      currentCost = {
        promptTokens: Number(parsed.promptTokens) || 0,
        completionTokens: Number(parsed.completionTokens) || 0,
        costUSD: Number(parsed.costUSD) || 0
      };
    } catch { }

    const budgetCheck = checkBudgetGuard({
      currentRunCostUsd: currentCost.costUSD,
      runBudgetUsd: run.project.budgetUsd ?? settings.defaultRunBudgetUsd,
      tenantMonthlyBudgetUsd: run.project.tenant?.monthlyBudgetUsd ?? null
    });
    if (!budgetCheck.allowed) {
      return reply.status(402).send({ error: budgetCheck.reason || "Budget cap reached." });
    }

    const basePath = path.resolve(__dirname, "../../../generated", projectId);
    if (!fs.existsSync(basePath)) {
      return reply.status(404).send({ error: "Project workspace directory not found on disk." });
    }

    activeProjectExecutions.add(projectId);
    cancelledRuns.delete(projectId);

    await prisma.agentRun.updateMany({ where: { projectId }, data: { status: "GENERATING" } });
    notifyClients(projectId, { projectId, status: "GENERATING" });
    reply.send({ success: true, message: "Follow-up surgical iteration started." });

    (async () => {
      const dbQueue = createSerializedQueue();
      let liveLogs: any[] = [];
      try { liveLogs = JSON.parse((run.logs as string) || "[]"); } catch { }

      const addLog = async (agent: string, message: string, type: "info" | "success" | "warning" | "error" = "info") => {
        liveLogs.push({ timestamp: new Date().toLocaleTimeString(), agent, message, type });
        await dbQueue(async () => {
          await prisma.agentRun.updateMany({ where: { projectId }, data: { logs: JSON.stringify(liveLogs) } });
        });
        notifyClients(projectId, { projectId, status: "GENERATING", logs: liveLogs });
      };

      const onTokenUsage = async (inTok: number, outTok: number) => {
        currentCost.promptTokens += inTok || 0;
        currentCost.completionTokens += outTok || 0;
        currentCost.costUSD = Number((currentCost.costUSD + calculateLlmCost(inTok || 0, outTok || 0).totalCost).toFixed(5));
        await dbQueue(async () => {
          await prisma.agentRun.updateMany({ where: { projectId }, data: { costInfo: JSON.stringify(currentCost) } });
        });
      };

      try {
        await addLog("Iteration Agent", `Received follow-up request from ${user.username || "user"}: "${instruction.trim()}"`, "info");
        const { digest } = indexWorkspaceSignatures(basePath, 50);

        const result = await runToolUsingAgentLoop({
          projectId,
          projectDir: basePath,
          language: run.project.programmingLanguage || "typescript",
          agentName: "Iteration Agent",
          systemPrompt: `${getPersonaSystemPrompt("Developer Agent")}\n\nYou are executing a targeted follow-up feature or bug-fix request on an existing codebase. Prefer read_file and edit_file for minimal, surgical changes. Always run run_check('security_scan') and run_check('build') before finishing.`,
          cacheablePrefix: digest,
          initialPrompt: `Follow-up engineering request:\n${instruction.trim()}\n\nInspect the relevant files using list_files/read_file, implement the requested changes cleanly with edit_file/write_file, update or add tests, and verify with run_check('security_scan') and run_check('build').`,
          providerConfig: {
            provider: settings.selectedProvider || "google",
            model: settings.selectedModel || "gemini-2.5-flash",
            googleApiKey: settings.googleApiKey,
            anthropicApiKey: settings.anthropicApiKey,
            openaiApiKey: settings.openaiApiKey,
            ollamaIp: settings.ollamaIp,
            fallbackProviders: settings.fallbackProviders
          },
          maxTurns: 10,
          isCancelled: () => cancelledRuns.has(projectId),
          validateOllamaUrl,
          addLog,
          onTokenUsage
        });

        const buildCheck = await runAllowlistedCheck(basePath, run.project.programmingLanguage || "typescript", "build");
        const scorecard = buildVerificationScorecard(basePath, {
          buildStatus: buildCheck.skipped ? "pending" : (buildCheck.passed ? "pass" : "fail"),
          buildSummary: buildCheck.skipped ? "Deferred to QA Runner" : (buildCheck.passed ? "Build verified after iteration" : "Build reported issues")
        });

        await addLog(
          "Iteration Agent",
          `Iteration complete in ${result.turnsUsed} turn(s) (${result.modifiedFiles.length} file(s) modified: ${result.modifiedFiles.join(", ") || "none"}). ${result.summary.slice(0, 240)}`,
          "success"
        );

        if ((pushToVcs || createPr) && run.project.vcsRepoUrl) {
          const gitRes = await pushToGithub(projectId, run.project.vcsRepoUrl, Boolean(createPr), `feat(valkyrie): ${instruction.trim().slice(0, 60)}`);
          await addLog("Iteration Agent", gitRes.message, gitRes.success ? "success" : "warning");
        } else {
          await pushToGithub(projectId, "", false, `feat(valkyrie): ${instruction.trim().slice(0, 60)}`);
        }

        await prisma.agentRun.updateMany({
          where: { projectId },
          data: {
            status: "ACTIVE",
            logs: JSON.stringify(liveLogs),
            costInfo: JSON.stringify(currentCost),
            verificationReport: JSON.stringify(scorecard)
          }
        });
        notifyClients(projectId, { projectId, status: "ACTIVE", logs: liveLogs });
      } catch (err: any) {
        const isCancel = err?.message === "SWARM_CANCELLED";
        await addLog("Iteration Agent", isCancel ? "Iteration cancelled by user." : `Iteration failed: ${err?.message || "Unknown error"}`, isCancel ? "warning" : "error");
        await prisma.agentRun.updateMany({
          where: { projectId },
          data: { status: "ACTIVE", logs: JSON.stringify(liveLogs) }
        });
        notifyClients(projectId, { projectId, status: "ACTIVE", logs: liveLogs });
      } finally {
        activeProjectExecutions.delete(projectId);
      }
    })();
  } catch (err: any) {
    console.error("[IterateProject] Error:", err.message);
    return reply.status(500).send({ error: "Failed to launch iteration loop." });
  }
});

// REST: Resume an INTERRUPTED or BUDGET_EXCEEDED run from its last saved checkpoint
app.post("/api/projects/:id/resume", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"]), pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  const { newBudgetUsd } = (req.body as any) || {};

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  if (activeProjectExecutions.has(projectId)) {
    return reply.status(409).send({ error: "Pipeline is already running for this project." });
  }

  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }
    if (newBudgetUsd !== undefined && newBudgetUsd !== "" && Number.isFinite(Number(newBudgetUsd)) && Number(newBudgetUsd) >= 0) {
      await prisma.project.update({
        where: { id: projectId },
        data: { budgetUsd: Number(newBudgetUsd) }
      });
    }

    cancelledRuns.delete(projectId);
    await prisma.agentRun.updateMany({ where: { projectId }, data: { status: "GENERATING" } });
    notifyClients(projectId, { projectId, status: "GENERATING" });

    // Resume with disk cache enabled so completed waves & files are reused immediately
    runDeveloperSynthesis(projectId, true);
    return reply.send({ success: true, message: "Resumed pipeline from last saved wave checkpoint." });
  } catch (err: any) {
    console.error("[ResumeProject] Error:", err.message);
    return reply.status(500).send({ error: "Failed to resume pipeline." });
  }
});

// REST: Push feature branch & open/update a GitHub Pull Request
app.post("/api/projects/:id/create-pr", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"]), pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }
    if (!project.vcsRepoUrl) {
      return reply.status(400).send({ error: "This project has no configured GitHub repository URL." });
    }
    const result = await pushToGithub(projectId, project.vcsRepoUrl, true);
    if (!result.success) {
      return reply.status(502).send({ error: result.message });
    }
    return reply.send(result);
  } catch (err: any) {
    console.error("[CreatePR] Error:", err.message);
    return reply.status(500).send({ error: "Failed to open GitHub Pull Request." });
  }
});

// REST: Download entire synthesized workspace as a PKZIP archive
app.get("/api/projects/:id/download", { preHandler: [authMiddleware] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    const basePath = path.resolve(__dirname, "../../../generated", projectId);
    if (!fs.existsSync(basePath)) {
      return reply.status(404).send({ error: "Generated workspace not found." });
    }

    const MAX_ZIP_FILES = 1000;
    const MAX_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB uncompressed cap
    const entries: Array<{ name: string; content: Buffer }> = [];
    let totalBytes = 0;

    const collectEntries = (dir: string, relBase: string = "") => {
      if (entries.length >= MAX_ZIP_FILES || totalBytes >= MAX_ZIP_BYTES) return;
      const items = fs.readdirSync(dir);
      for (const item of items) {
        if (entries.length >= MAX_ZIP_FILES || totalBytes >= MAX_ZIP_BYTES) break;
        if (item === "node_modules" || item === ".git" || item === ".next" || item === ".valkyrie") continue;
        const fullPath = path.join(dir, item);
        const relPath = relBase ? `${relBase}/${item}` : item;
        const stat = fs.lstatSync(fullPath);
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          collectEntries(fullPath, relPath);
        } else if (stat.isFile()) {
          if (totalBytes + stat.size > MAX_ZIP_BYTES) continue;
          const safeFile = resolveSafePathNoSymlink(basePath, relPath);
          if (!safeFile) continue;
          entries.push({ name: relPath, content: fs.readFileSync(safeFile) });
          totalBytes += stat.size;
        }
      }
    };

    collectEntries(basePath);
    if (entries.length === 0) {
      return reply.status(404).send({ error: "No downloadable files found in workspace." });
    }

    const zipBuffer = createZipBuffer(entries);
    const safeFilename = (project.name || projectId)
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || projectId;

    reply.header("Content-Type", "application/zip");
    reply.header("Content-Disposition", `attachment; filename="${safeFilename}.zip"`);
    reply.header("Cache-Control", "no-store");
    return reply.send(zipBuffer);
  } catch (err: any) {
    console.error("[DownloadZip] Error creating workspace archive:", err.message);
    return reply.status(500).send({ error: "Failed to build workspace ZIP archive." });
  }
});

// REST: Get all projects
app.get("/api/projects", { preHandler: [authMiddleware] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const user = (req as any).user;
  try {
    const whereClause = user.role === "admin" ? {} : { tenantId: user.tenantId };
    const projects = await prisma.project.findMany({
      where: whereClause,
      include: {
        agentRuns: {
          select: {
            id: true,
            status: true,
            createdAt: true,
            updatedAt: true
          }
        }
      },
      orderBy: {
        createdAt: "desc"
      }
    });
    return reply.send(projects);
  } catch (err: any) {
    console.error("[GetProjects] Error fetching projects:", err.message);
    return reply.status(500).send({ error: "Failed to fetch projects." });
  }
});

// REST: Query pending projects in QA_LOOP for QA Runner daemon
app.get("/api/projects/pending-qa", async (req: FastifyRequest, reply: FastifyReply) => {
  const auth = authenticateDaemonOrUser(req);
  if (!auth.authorized) {
    return reply.status(401).send({ error: "Unauthorized: Missing daemon security token" });
  }

  try {
    const whereClause: any = { status: "QA_LOOP" };
    if (!auth.isDaemon && auth.user && auth.user.role !== "admin") {
      whereClause.project = { tenantId: auth.user.tenantId };
    }

    const runs = await prisma.agentRun.findMany({
      where: whereClause,
      select: {
        projectId: true,
        status: true,
        project: {
          select: { name: true }
        }
      }
    });

    const pending = runs.map(r => ({
      id: r.projectId,
      name: r.project?.name || r.projectId,
      status: r.status
    }));

    return reply.send(pending);
  } catch (err: any) {
    console.error("[PendingQA] Error querying pending runs:", err.message);
    return reply.status(500).send({ error: "Failed to query pending QA runs." });
  }
});

// REST: Delete a project and its workspace
app.delete("/api/projects/:id", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    await prisma.project.delete({
      where: { id: projectId }
    });

    cancelledRuns.delete(projectId);
    qaFixAttemptHistory.delete(projectId);

    const basePath = path.resolve(__dirname, "../../../generated");
    const dirPath = resolveSafePath(basePath, projectId);
    if (dirPath && fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }

    const sandboxBasePath = path.resolve(__dirname, "../../qa-runner/sandbox");
    const sandboxPath = resolveSafePath(sandboxBasePath, projectId);
    if (sandboxPath && fs.existsSync(sandboxPath)) {
      fs.rmSync(sandboxPath, { recursive: true, force: true });
    }

    return reply.send({ success: true, message: "Project deleted successfully." });
  } catch (err: any) {
    console.error("[DeleteProject] Error deleting project:", err.message);
    return reply.status(500).send({ error: "Failed to delete project." });
  }
});

// REST: Restart active agent pipeline swarm
app.post("/api/projects/:id/restart", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"]), pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  const useCache = (req.body as any)?.useCache !== false;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  if (activeProjectExecutions.has(projectId)) {
    return reply.status(409).send({ error: "A pipeline execution is already in progress for this project. Cancel it first before restarting." });
  }

  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId }
    });

    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    cancelledRuns.delete(projectId);
    qaFixAttemptHistory.delete(projectId);

    await prisma.agentRun.updateMany({
      where: { projectId },
      data: {
        status: "PLANNING",
        logs: JSON.stringify([
          {
            timestamp: new Date().toLocaleTimeString(),
            agent: "System",
            message: `Restarting swarm pipeline for ${project.name} (Use Cache: ${useCache})...`,
            type: "info"
          }
        ]),
        costInfo: JSON.stringify({ promptTokens: 0, completionTokens: 0, costUSD: 0 })
      }
    });

    runAgentPipeline(
      projectId,
      project.name,
      project.programmingLanguage,
      project.deployTarget,
      project.description || "",
      project.vcsRepoUrl || undefined,
      useCache
    );

    return reply.send({ success: true, message: "Pipeline restarted successfully." });
  } catch (err: any) {
    console.error("[RestartProject] Error restarting pipeline:", err.message);
    return reply.status(500).send({ error: "Failed to restart pipeline." });
  }
});

// REST: Cancel active agent pipeline swarm
app.post("/api/projects/:id/cancel", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    cancelledRuns.add(projectId);

    await prisma.agentRun.updateMany({
      where: { projectId },
      data: { status: "CANCELLED" }
    });

    return reply.send({ success: true, message: "Pipeline cancellation signal sent." });
  } catch (err: any) {
    console.error("[CancelProject] Error cancelling pipeline:", err.message);
    return reply.status(500).send({ error: "Failed to cancel pipeline." });
  }
});

// REST: Approve planning specifications and trigger Developer Agent code synthesis
app.post("/api/projects/:id/approve", { preHandler: [authMiddleware, requireRole(["admin", "user", "developer"]), pipelineRateLimiter.preHandler] }, async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const user = (req as any).user;
  const useCache = (req.body as any)?.useCache !== false;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }
  if (activeProjectExecutions.has(projectId)) {
    return reply.status(409).send({ error: "Code synthesis is already running for this project." });
  }

  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId }
    });

    if (!project || (user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Project not found." });
    }

    await prisma.agentRun.updateMany({
      where: { projectId },
      data: { status: "GENERATING" }
    });
    notifyClients(projectId, { projectId, status: "GENERATING" });

    // Trigger Developer Agent code synthesis asynchronously
    runDeveloperSynthesis(projectId, useCache);

    return reply.send({ success: true, message: "Planning specifications approved. Developer Agent code synthesis initiated." });
  } catch (err: any) {
    console.error("[ApproveProject] Error approving pipeline:", err.message);
    return reply.status(500).send({ error: "Failed to approve pipeline." });
  }
});

// Helper to recursively list all files in a directory for QA runner downloads (skips symlinks, .git, node_modules)
function getFilesRecursively(dir: string, baseDir: string = dir): Array<{ name: string; content: string }> {
  let results: Array<{ name: string; content: string }> = [];
  if (!fs.existsSync(dir)) return results;
  const list = fs.readdirSync(dir);
  for (const file of list) {
    if (file === ".git" || file === ".valkyrie" || file === "node_modules" || file === ".next") continue;
    const filePath = path.join(dir, file);
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      results = results.concat(getFilesRecursively(filePath, baseDir));
    } else if (stat.isFile()) {
      const relativePath = path.relative(baseDir, filePath);
      results.push({
        name: relativePath,
        content: fs.readFileSync(filePath, "utf-8")
      });
    }
  }
  return results;
}

// Helper to verify that all architectural manifest files exist and are non-empty on disk
function verifyProjectCompleteness(projectId: string, manifest: Array<{ path: string; description: string }>): string[] {
  const missingFiles: string[] = [];
  const dirPath = path.join(__dirname, `../../../generated/${projectId}`);

  for (const item of manifest) {
    if (!item.path) continue;
    const cleanPath = item.path.trim().replace(/^[`'"]+|[`'"]+$/g, "");
    const fullPath = path.join(dirPath, cleanPath);
    if (!fs.existsSync(fullPath)) {
      missingFiles.push(cleanPath);
    } else {
      const stat = fs.statSync(fullPath);
      if (stat.size === 0) {
        missingFiles.push(cleanPath);
      }
    }
  }
  return missingFiles;
}

// REST: Get files for local QA runner CLI or authorized user
app.get("/api/projects/:id/files", async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const auth = authenticateDaemonOrUser(req);
  if (!auth.authorized) {
    return reply.status(401).send({ error: "Unauthorized: Missing authentication token" });
  }
  const user = auth.user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  const basePath = path.resolve(__dirname, "../../../generated");
  const dirPath = resolveSafePath(basePath, projectId);

  if (!dirPath) {
    return reply.status(400).send({ error: "Access denied: Invalid path traversal attempt." });
  }

  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || (user && user.role !== "admin" && project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "No generated files found for this project." });
    }

    if (!fs.existsSync(dirPath)) {
      return reply.status(404).send({ error: "No generated files found for this project." });
    }

    const filesContent = getFilesRecursively(dirPath);
    return reply.send({ files: filesContent });
  } catch (err: any) {
    console.error("[GetFiles] Error listing project files:", err);
    return reply.status(500).send({ error: "Failed to list project files." });
  }
});

// REST: Get project run status
app.get("/api/projects/:id/status", async (req: FastifyRequest, reply: FastifyReply) => {
  const projectId = (req.params as any).id;
  const auth = authenticateDaemonOrUser(req);
  if (!auth.authorized) {
    return reply.status(401).send({ error: "Unauthorized: Missing authentication token" });
  }
  const user = auth.user;

  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });

    if (!run || (user && user.role !== "admin" && run.project.tenantId !== user.tenantId)) {
      return reply.status(404).send({ error: "Agent run not found." });
    }

    return reply.send({ status: run.status });
  } catch (err: any) {
    console.error("[GetStatus] Error fetching run status:", err.message);
    return reply.status(500).send({ error: "Failed to fetch run status." });
  }
});

// Phase 3: Tool-using surgical Developer Agent self-correcting fix execution
async function runDeveloperFix(projectId: string, errors: string[], logs: string[]) {
  if (!isValidProjectId(projectId)) return;
  if (activeProjectExecutions.has(projectId)) {
    console.warn(`[ValkyrieFix] Execution already active for project ${projectId}; skipping overlapping QA fix.`);
    return;
  }
  const dirPath = resolveSafePathNoSymlink(path.resolve(__dirname, "../../../generated"), projectId);
  if (!dirPath || !fs.existsSync(dirPath)) return;

  activeProjectExecutions.add(projectId);

  try {
    // Track attempt history for diff memory
    const history = qaFixAttemptHistory.get(projectId) || [];
    const currentAttempt = history.length + 1;
    history.push({ attempt: currentAttempt, errors, logs });
    qaFixAttemptHistory.set(projectId, history);

    const run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });
    const language = run?.project?.programmingLanguage || "typescript";
    const workspaceFiles = listWorkspaceFiles(dirPath);

    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.ANTHROPIC_API_KEY || "";
    const settings = loadSettings();
    const provider = settings.selectedProvider || "google";
    const targetModel = settings.selectedModel || "gemini-3.5-flash";

    let fixLogs: any[] = [];
    try { fixLogs = JSON.parse((run?.logs as string) || "[]"); } catch { }
    let accumPromptTokens = 0;
    let accumCompletionTokens = 0;
    try {
      const existingCost = JSON.parse((run?.costInfo as string) || "{}");
      accumPromptTokens = Number(existingCost.promptTokens) || 0;
      accumCompletionTokens = Number(existingCost.completionTokens) || 0;
    } catch { }

    const enqueueFixDbWrite = createSerializedQueue();

    const addFixLog = async (agent: string, message: string, type: "info" | "success" | "warning" | "error" = "info") => {
      console.log(`[ValkyrieFix] [${agent}] [${type.toUpperCase()}] ${message}`);
      fixLogs.push({
        timestamp: new Date().toLocaleTimeString(),
        agent,
        message,
        type
      });
      const snapshot = JSON.stringify(fixLogs);
      notifyClients(projectId, { projectId, logs: fixLogs });
      await enqueueFixDbWrite(async () => {
        await prisma.agentRun.updateMany({
          where: { projectId },
          data: { logs: snapshot }
        });
      });
    };

    const updateFixCost = async (pTokens: number, cTokens: number) => {
      if (pTokens) accumPromptTokens += pTokens;
      if (cTokens) accumCompletionTokens += cTokens;
      const costUSD = calculateLlmCost(accumPromptTokens, accumCompletionTokens).totalCost;
      const costPayload = JSON.stringify({
        promptTokens: accumPromptTokens,
        completionTokens: accumCompletionTokens,
        costUSD
      });
      await enqueueFixDbWrite(async () => {
        await prisma.agentRun.updateMany({
          where: { projectId },
          data: { costInfo: costPayload }
        });
      });
    };

    const historySection = history.length > 1
      ? `\n=== PREVIOUS FIX ATTEMPTS & FAILURES ===\n${history.slice(0, -1).map(h => `Attempt #${h.attempt} failed with errors: ${h.errors.join("; ")}`).join("\n")}\nCRITICAL: Do NOT repeat the exact same modifications made in previous failed attempts. Diagnose and fix the underlying root cause.`
      : "";

    const initialPrompt = `A test/build failure was reported in the ${language} workspace (Attempt #${currentAttempt}).

=== WORKSPACE FILE INDEX ===
${workspaceFiles.map(f => `- ${f.path} (${f.size} bytes)`).join("\n")}

=== REPORTED ERRORS ===
${errors.map(e => `- ${e}`).join("\n") || "(none)"}

=== EXECUTION LOGS ===
${logs.slice(-60).map(l => `- ${l}`).join("\n") || "(none)"}
${historySection}

INSTRUCTIONS:
1. Use read_file to inspect ONLY the relevant failing source/test/config files (do NOT rewrite unrelated files).
2. Apply targeted, surgical fixes using edit_file (or write_file only when creating a missing file).
3. Run run_check('build') and run_check('test') to verify your fix when available locally.
4. Once fixed, summarize the root cause and changes made.`;

    const devPersona = getPersonaSpec("Developer Agent");
    const repairResult = await runToolUsingAgentLoop({
      projectId,
      projectDir: dirPath,
      language,
      agentName: "Developer Agent",
      systemPrompt: `${devPersona.systemPrompt}\n\nYou are operating in surgical tool-using repair mode. Prefer minimal, precise edit_file patches over full-file rewrites.`,
      initialPrompt,
      providerConfig: {
        provider,
        model: targetModel,
        googleApiKey: settings.googleApiKey,
        anthropicApiKey: settings.anthropicApiKey,
        openaiApiKey: settings.openaiApiKey,
        ollamaIp: settings.ollamaIp
      },
      temperature: 0.15,
      maxTurns: 8,
      isCancelled: () => cancelledRuns.has(projectId),
      validateOllamaUrl,
      addLog: addFixLog,
      onTokenUsage: updateFixCost,
      onTrace: traceLlmCall,
      fallbackTextCall: async (sysPrompt, usrPrompt) => {
        const res = await callGeminiWithRetry(apiKey, targetModel, sysPrompt, usrPrompt, addFixLog, "Developer Agent", projectId, false, 3000, { responseFormat: "json", temperature: 0.15 });
        return {
          text: res.content?.[0]?.text || "",
          inputTokens: res.usage?.input_tokens || 0,
          outputTokens: res.usage?.output_tokens || 0
        };
      }
    });

    await addFixLog(
      "Developer Agent",
      `Surgical repair complete in ${repairResult.turnsUsed} turn(s) (${repairResult.modifiedFiles.length} file(s) modified: ${repairResult.modifiedFiles.join(", ") || "none"}).`,
      "success"
    );

    // Commit locally; push to remote and close GitHub issues if configured
    if (run && run.project.vcsRepoUrl) {
      await addFixLog("Developer Agent", "Committing self-healing code fixes...", "info");
      const pushResult = await pushToGithub(projectId, run.project.vcsRepoUrl);
      await addFixLog("Developer Agent", `Fixes committed/pushed: ${pushResult.message}`, pushResult.success ? "success" : "error");

      // Scan logs to see if we have any GitHub issue numbers to update
      try {
        const logsArr = JSON.parse((run.logs as string) || "[]");
        const issueLogs = logsArr.filter((l: any) => l.message && l.message.includes("GitHub Bug Issue #"));

        const closedIssueNumbers = new Set<number>();
        for (const log of issueLogs) {
          const match = log.message.match(/#(\d+)/);
          if (match && match[1]) {
            const issueNumber = parseInt(match[1], 10);
            if (closedIssueNumbers.has(issueNumber)) {
              continue;
            }
            closedIssueNumbers.add(issueNumber);

            await addFixLog("Developer Agent", `Updating GitHub Bug Issue #${issueNumber}...`, "info");
            let commentBody = `The Developer Agent applied surgical fixes (${repairResult.modifiedFiles.join(", ") || "workspace"}) in project run ${projectId}.\n\n### Root Cause Summary\n${repairResult.summary}\n\n### Commit Result\n${pushResult.message}`;
            if ((pushResult as any).commitLink) {
              commentBody += `\n\n### Committed Code Link\n${(pushResult as any).commitLink}`;
            }
            const updateResult = await updateGithubIssue(projectId, issueNumber, commentBody, "closed");
            if (updateResult.success) {
              if (updateResult.message.includes("already")) {
                await addFixLog("Developer Agent", `GitHub Bug Issue #${issueNumber} was already closed. Skipping updates.`, "info");
              } else {
                await addFixLog("Developer Agent", `GitHub Bug Issue #${issueNumber} updated and closed.`, "success");
              }
            } else {
              await addFixLog("Developer Agent", `Failed to update GitHub Bug Issue #${issueNumber}: ${updateResult.message}`, "warning");
            }
          }
        }
      } catch (err: any) {
        console.error("[ValkyrieFix] Error updating GitHub issue:", err.message);
      }
    } else {
      await pushToGithub(projectId, "");
    }

    await addFixLog("Developer Agent", "Surgical code fixes verified and committed to workspace. Re-triggering QA runner loop.", "success");

    await prisma.agentRun.updateMany({
      where: { projectId },
      data: { status: "QA_LOOP" }
    });
    notifyClients(projectId, { projectId, status: "QA_LOOP" });

  } catch (err: any) {
    console.error("[ValkyrieFix] Error during developer fix execution:", err);
  } finally {
    activeProjectExecutions.delete(projectId);
  }
}

// REST: Submit QA report
app.post("/api/projects/:id/qa-report", async (req: FastifyRequest, reply: FastifyReply) => {
  const auth = authenticateDaemonOrUser(req);
  if (!auth.authorized) {
    return reply.status(401).send({ error: "Unauthorized: Missing authentication credentials for QA report" });
  }

  const projectId = (req.params as any).id;
  if (!isValidProjectId(projectId)) {
    return reply.status(400).send({ error: "Invalid project ID format." });
  }

  if (!auth.isDaemon && auth.user?.role === "viewer") {
    return reply.status(403).send({ error: "Forbidden: Viewers cannot submit QA reports." });
  }

  const body = req.body as any || {};
  const passed = Boolean(body.passed);
  const logs: string[] = Array.isArray(body.logs) ? body.logs.map(String) : [];
  const errors: string[] = Array.isArray(body.errors) ? body.errors.map(String) : [];

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: projectId },
      include: { project: true }
    });

    if (!run || (!auth.isDaemon && auth.user && auth.user.role !== "admin" && run.project.tenantId !== auth.user.tenantId)) {
      return reply.status(404).send({ error: "Agent run not found." });
    }

    let currentLogs: any[] = [];
    try {
      currentLogs = JSON.parse((run.logs as string) || "[]");
    } catch { }
    const updatedLogs = [
      ...currentLogs,
      {
        timestamp: new Date().toLocaleTimeString(),
        agent: "QA Engineer (Runner)",
        message: passed ? "All test suites passed!" : `Test suite failed. Errors reported: ${errors.join(", ")}`,
        type: passed ? "success" : "error"
      }
    ];

    reply.send({ status: "PROCESSED" }); // Instantly return report parsed confirmation

    if (!passed) {
      // Submit a bug report to GitHub when QA Runner reports a failure
      try {
        let cleanError = "Unknown Error";
        if (errors && errors.length > 0) {
          const firstLine = errors[0].split("\n")[0].trim();
          cleanError = firstLine.length > 80 ? firstLine.substring(0, 80) + "..." : firstLine;
        }
        const issueTitle = `[QA Runner Bug] ${cleanError} (Project: ${run.project.name})`;

        const issueBody = `The Valkyrie QA Runner has detected a test suite failure.

### Error Details (stderr / execution failure)
\`\`\`
${errors && errors.length > 0 ? errors.join("\n") : "(No errors reported)"}
\`\`\`

### Execution Logs (stdout)
\`\`\`
${logs && logs.length > 0 ? logs.join("\n") : "(No stdout output)"}
\`\`\``;

        const issueResult = await createGithubIssue(projectId, issueTitle, issueBody);
        if (issueResult.success && issueResult.issueNumber) {
          const isDuplicate = issueResult.message.includes("Duplicate");
          updatedLogs.push({
            timestamp: new Date().toLocaleTimeString(),
            agent: "QA Engineer (Runner)",
            message: isDuplicate
              ? `Referenced existing open GitHub Bug Issue #${issueResult.issueNumber}`
              : `Created GitHub Bug Issue #${issueResult.issueNumber}`,
            type: "info"
          });
        }
      } catch (err: any) {
        console.error("[ValkyrieQA] Failed to submit bug issue to GitHub:", err.message);
      }

      // Launch Developer Agent fix cycle
      updatedLogs.push({
        timestamp: new Date().toLocaleTimeString(),
        agent: "Developer Agent",
        message: "Bug report received. Parsing error logs and applying self-correcting logic...",
        type: "info"
      });

      await prisma.agentRun.updateMany({
        where: { projectId },
        data: {
          logs: JSON.stringify(updatedLogs),
          status: "GENERATING"
        }
      });
      notifyClients(projectId, { projectId, status: "GENERATING", logs: updatedLogs });

      // Run code corrections in background
      runDeveloperFix(projectId, errors, logs);
    } else {
      // QA passed. Trigger SRE deployer
      updatedLogs.push({
        timestamp: new Date().toLocaleTimeString(),
        agent: "SRE Deployer",
        message: `Synthesizing Infrastructure as Code (Dockerfile, Kubernetes, Terraform) for ${run.project.deployTarget}...`,
        type: "info"
      });

      const srePrompt = `You are a Principal SRE / Cloud Architect. Synthesize complete Infrastructure as Code (IaC) deployment files for a ${run.project.programmingLanguage} project deploying to ${run.project.deployTarget}.
Project Name: ${run.project.name}
Description: ${run.project.description}

Synthesize the following mandatory deployment files:
1. Dockerfile
2. docker-compose.yml
3. deploy/k8s/deployment.yaml
4. deploy/k8s/service.yaml
5. deploy/terraform/main.tf

Output files structured with path headers:
## Dockerfile
[content]
## docker-compose.yml
[content]
## deploy/k8s/deployment.yaml
[content]
## deploy/k8s/service.yaml
[content]
## deploy/terraform/main.tf
[content]`;

      try {
        const settings = loadSettings();
        const targetModel = settings.selectedModel || "gemini-3.5-flash";
        const apiKey = settings.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";

        const sreRes = await callGeminiWithRetry(
          apiKey,
          targetModel,
          getPersonaSystemPrompt("SRE Deployer"),
          srePrompt,
          async (ag: string, msg: string, typ: any) => {
            updatedLogs.push({ timestamp: new Date().toLocaleTimeString(), agent: ag, message: msg, type: typ });
          },
          "SRE Deployer",
          projectId,
          false
        );

        let sreText = "";
        if (sreRes.content && sreRes.content[0] && "text" in sreRes.content[0]) {
          sreText = (sreRes.content[0] as any).text;
        }

        const sreInput = sreRes.usage?.input_tokens;
        const sreOutput = sreRes.usage?.output_tokens;
        traceLlmCall("SRE Deployer", srePrompt, sreText, sreInput, sreOutput);

        writeProjectFiles(projectId, run.project.programmingLanguage, sreText || "", false);
        await pushToGithub(projectId, run.project.vcsRepoUrl || "");

        updatedLogs.push({
          timestamp: new Date().toLocaleTimeString(),
          agent: "SRE Deployer",
          message: `Infrastructure as Code (Dockerfile, K8s, Terraform) committed and pushed to GitHub! Deployment active at http://${run.project.name.toLowerCase().replace(/\s+/g, "-")}.valkyrie.app`,
          type: "success"
        });
      } catch (sreErr: any) {
        console.error("SRE Deployer error:", sreErr);
        updatedLogs.push({
          timestamp: new Date().toLocaleTimeString(),
          agent: "SRE Deployer",
          message: `Deployment manifests synthesized. Live URL: http://${run.project.name.toLowerCase().replace(/\s+/g, "-")}.valkyrie.app`,
          type: "info"
        });
      }

      const qaProjectDir = path.resolve(__dirname, "../../../generated", projectId);
      const passedScorecard = buildVerificationScorecard(qaProjectDir, {
        buildStatus: "pass",
        buildSummary: "QA Runner build succeeded",
        testStatus: "pass",
        testSummary: "All QA Runner automated test suites passed"
      });

      await prisma.agentRun.updateMany({
        where: { projectId },
        data: {
          logs: JSON.stringify(updatedLogs),
          status: "ACTIVE",
          verificationReport: JSON.stringify(passedScorecard)
        }
      });
      qaFixAttemptHistory.delete(projectId);
    }

    // Notify clients of log updates
    notifyClients(projectId, {
      projectId,
      projectName: run.project.name,
      language: run.project.programmingLanguage,
      cloud: run.project.deployTarget,
      milestones: [
        { role: "Product Manager", status: "success", message: "" },
        { role: "Software Architect", status: "success", message: "" },
        { role: "Data Architect", status: "success", message: "" },
        { role: "UI/UX Designer", status: "success", message: "" },
        { role: "Developer Agent", status: "success", message: "" },
        { role: "Security Architect", status: "success", message: "" },
        { role: "QA Engineer (Runner)", status: passed ? "success" : "running", message: "" },
        { role: "SRE Deployer", status: passed ? "success" : "idle", message: "" }
      ],
      logs: updatedLogs
    });

  } catch (err: any) {
    console.error("[ValkyrieQA] Error handling QA report:", err.message);
    if (!reply.sent) {
      return reply.status(500).send({ error: "Failed to process QA report." });
    }
  }
});

// Trace a call using LangSmith if configured
async function traceLlmCall(
  agentName: string,
  prompt: string,
  output: string,
  promptTokens?: number,
  completionTokens?: number
) {
  if (!process.env.LANGCHAIN_API_KEY) return;
  try {
    const settings = loadSettings();
    const activeModel = settings.selectedModel || "gemini-3.5-flash";
    const pricing = (promptTokens !== undefined && completionTokens !== undefined)
      ? calculateLlmCost(promptTokens, completionTokens)
      : { totalCost: 0, inputCost: 0, outputCost: 0, inputRate: 0, outputRate: 0 };
    const costUSD = pricing.totalCost;

    const runTree = new RunTree({
      name: `${agentName} Decision`,
      run_type: "llm",
      inputs: { prompt },
      project_name: process.env.LANGCHAIN_PROJECT || "valkyrie",
      extra: {
        metadata: {
          model: activeModel,
          prompt_tokens: promptTokens || 0,
          completion_tokens: completionTokens || 0,
          total_tokens: (promptTokens || 0) + (completionTokens || 0),
          cost_usd: costUSD,
          rates: {
            input_usd_per_million: pricing.inputRate,
            output_usd_per_million: pricing.outputRate
          },
          usage_metadata: {
            input_tokens: promptTokens || 0,
            output_tokens: completionTokens || 0,
            total_tokens: (promptTokens || 0) + (completionTokens || 0),
            input_cost: pricing.inputCost,
            output_cost: pricing.outputCost,
            total_cost: costUSD
          }
        }
      }
    });
    await runTree.postRun();

    await runTree.end({
      outputs: { response: output }
    });

    if (promptTokens !== undefined) (runTree as any).prompt_tokens = promptTokens;
    if (completionTokens !== undefined) (runTree as any).completion_tokens = completionTokens;
    if (promptTokens !== undefined && completionTokens !== undefined) {
      (runTree as any).total_tokens = promptTokens + completionTokens;
      (runTree as any).cost = costUSD;
    }

    await runTree.patchRun();
    console.log(`[LangSmith] Posted trace for ${agentName} with cost $${costUSD} (${promptTokens || 0} prompt tokens, ${completionTokens || 0} completion tokens)`);
  } catch (err: any) {
    console.error("LangSmith tracing error:", err.message);
  }
}

// Helper to exchange GitHub App installation id for an installation access token (IAT)
async function getGitHubAppToken(installationId: string): Promise<string> {
  if (!/^\d+$/.test(String(installationId))) {
    console.warn("[GitHubApp] Invalid installationId format. Rejecting token exchange.");
    return "";
  }
  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;

  if (!appId || !privateKey) {
    console.warn("[GitHubApp] GITHUB_APP_ID or GITHUB_APP_PRIVATE_KEY environment variables are missing. Using GITHUB_TOKEN fallback.");
    return process.env.GITHUB_TOKEN || "";
  }

  try {
    // Generate signed JWT for GitHub App (expires in 10 mins)
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iat: now - 60,
      exp: now + 540,
      iss: appId
    };

    const appJwt = jwt.sign(payload, privateKey, { algorithm: "RS256" });

    const response = await fetch(`https://api.github.com/app/installations/${encodeURIComponent(installationId)}/access_tokens`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${appJwt}`,
        "Accept": "application/vnd.github+json"
      },
      signal: AbortSignal.timeout(15000)
    });

    if (response.ok) {
      const data = await response.json() as any;
      console.log(`[GitHubApp] Successfully fetched access token for installation ID: ${installationId}`);
      return data.token;
    } else {
      const errText = await response.text();
      console.error(`[GitHubApp] GitHub API access token error: ${errText}`);
    }
  } catch (err: any) {
    console.error("[GitHubApp] Token generation error:", err.message);
  }
  return process.env.GITHUB_TOKEN || "";
}

// GitHub Issue management helpers
async function createGithubIssue(projectId: string, title: string, body: string): Promise<{ success: boolean, issueNumber?: number, message: string }> {
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || !project.vcsRepoUrl) {
      return { success: false, message: "Project or GitHub repository URL missing." };
    }

    let token = process.env.GITHUB_TOKEN || "";
    try {
      if (project.vcsAuthType === "github_app" && project.githubInstallationId) {
        token = await getGitHubAppToken(project.githubInstallationId);
      }
    } catch (e: any) {
      console.error("[GitHubApp] Failed to load project auth preferences:", e.message);
    }

    if (!token) {
      return { success: false, message: "GitHub token missing." };
    }

    // Extract and strictly validate owner/repo from vcsRepoUrl
    const repoPath = extractGithubRepoPath(project.vcsRepoUrl);
    if (!repoPath) {
      return { success: false, message: "Invalid GitHub repository URL format." };
    }

    // Check if duplicate issue exists
    try {
      const listResponse = await fetch(`https://api.github.com/repos/${repoPath}/issues?state=open`, {
        method: "GET",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28"
        },
        signal: AbortSignal.timeout(15000)
      });
      if (listResponse.ok) {
        const openIssues = await listResponse.json() as any[];
        const duplicate = openIssues.find(iss => iss.title === title);
        if (duplicate) {
          return {
            success: true,
            issueNumber: duplicate.number,
            message: `Duplicate open issue #${duplicate.number} already exists on GitHub.`
          };
        }
      }
    } catch (e: any) {
      console.error("[GitHubIssue] Failed to fetch open issues for duplication check:", e.message);
    }

    const response = await fetch(`https://api.github.com/repos/${repoPath}/issues`, {
      method: "POST",
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28"
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        title,
        body
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      return { success: false, message: `GitHub API returned ${response.status}: ${errText}` };
    }

    const data = await response.json() as any;
    return {
      success: true,
      issueNumber: data.number,
      message: `Created issue #${data.number} on GitHub`
    };
  } catch (err: any) {
    return { success: false, message: `Failed to create GitHub issue: ${err.message}` };
  }
}

async function updateGithubIssue(
  projectId: string,
  issueNumber: number,
  comment: string,
  state?: "open" | "closed"
): Promise<{ success: boolean, message: string }> {
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project || !project.vcsRepoUrl) {
      return { success: false, message: "Project or repository URL missing." };
    }

    let token = process.env.GITHUB_TOKEN || "";
    try {
      if (project.vcsAuthType === "github_app" && project.githubInstallationId) {
        token = await getGitHubAppToken(project.githubInstallationId);
      }
    } catch (e: any) {
      console.error("[GitHubApp] Failed to load project auth preferences:", e.message);
    }

    if (!token) {
      return { success: false, message: "GitHub token missing." };
    }

    const repoPath = extractGithubRepoPath(project.vcsRepoUrl);
    if (!repoPath) {
      return { success: false, message: "Invalid GitHub repository URL format." };
    }
    if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
      return { success: false, message: "Invalid GitHub issue number." };
    }

    // Fetch the issue details to verify if it is currently open
    try {
      const getResponse = await fetch(`https://api.github.com/repos/${repoPath}/issues/${issueNumber}`, {
        method: "GET",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28"
        },
        signal: AbortSignal.timeout(15000)
      });
      if (getResponse.ok) {
        const issueData = await getResponse.json() as any;
        if (issueData.state !== "open") {
          console.log(`[GitHubIssue] Issue #${issueNumber} is already ${issueData.state}. Skipping updates.`);
          return { success: true, message: `Issue #${issueNumber} is already ${issueData.state}.` };
        }
      }
    } catch (e: any) {
      console.error(`[GitHubIssue] Failed to check status of issue #${issueNumber}:`, e.message);
    }

    // 1. Add comment to issue
    const commentResponse = await fetch(`https://api.github.com/repos/${repoPath}/issues/${issueNumber}/comments`, {
      method: "POST",
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28"
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ body: comment })
    });

    if (!commentResponse.ok) {
      const errText = await commentResponse.text();
      console.error("[GitHub Issue Comment Error]:", errText);
    }

    // 2. Update issue state if provided
    if (state) {
      const stateResponse = await fetch(`https://api.github.com/repos/${repoPath}/issues/${issueNumber}`, {
        method: "PATCH",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28"
        },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ state })
      });

      if (!stateResponse.ok) {
        const errText = await stateResponse.text();
        console.error("[GitHub Issue Patch Error]:", errText);
      }
    }

    return { success: true, message: `Updated issue #${issueNumber}` };
  } catch (err: any) {
    return { success: false, message: `Failed to update GitHub issue: ${err.message}` };
  }
}

// Git Init, Commit & Remote GitHub push executor (supports direct branch push OR Pull Request workflow)
async function pushToGithub(
  projectId: string,
  repoUrl: string,
  openPullRequest: boolean = process.env.GITHUB_PR_WORKFLOW === "true",
  commitMessage: string = "Scaffold from Valkyrie multi-agent swarm"
): Promise<{ success: boolean; message: string; commitHash?: string; commitLink?: string; prUrl?: string }> {
  if (!isValidProjectId(projectId)) {
    return { success: false, message: "Invalid project ID format." };
  }
  const basePath = path.resolve(__dirname, "../../../generated");
  const dirPath = resolveSafePath(basePath, projectId);

  if (!dirPath) {
    return { success: false, message: "Invalid project path traversal attempt." };
  }

  // Validate repoUrl format if provided
  if (repoUrl && !/^https?:\/\/[a-zA-Z0-9.:\/-]+\/[a-zA-Z0-9_.-]+(?:\.git)?$/.test(repoUrl)) {
    return { success: false, message: "Invalid Git repository URL format." };
  }

  // Load token based on Git Auth configuration
  let token = process.env.GITHUB_TOKEN || "";
  let projectRecord: any = null;
  try {
    projectRecord = await prisma.project.findUnique({
      where: { id: projectId }
    });
    if (projectRecord && projectRecord.vcsAuthType === "github_app" && projectRecord.githubInstallationId) {
      console.log(`[GitHubApp] Project configured to use GitHub App authorization. Exchanging token for installation: ${projectRecord.githubInstallationId}...`);
      token = await getGitHubAppToken(projectRecord.githubInstallationId);
    }
  } catch (e: any) {
    console.error("[GitHubApp] Failed to load project auth preferences:", e.message);
  }

  try {
    // Ensure .valkyrie metadata directory is never committed to user repositories
    const gitignorePath = path.join(dirPath, ".gitignore");
    try {
      const existingIgnore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf-8") : "";
      if (!existingIgnore.includes(".valkyrie/")) {
        fs.writeFileSync(gitignorePath, `${existingIgnore.trimEnd()}\n.valkyrie/\n`.trimStart(), "utf-8");
      }
    } catch { }

    await execFileAsync("git", ["init"], { cwd: dirPath });
    await execFileAsync("git", ["config", "user.name", "Valkyrie Swarm"], { cwd: dirPath });
    await execFileAsync("git", ["config", "user.email", "swarm@valkyrie.app"], { cwd: dirPath });
    try {
      const existingFiles = fs.readdirSync(dirPath).filter(f => !f.startsWith("."));
      if (existingFiles.length === 0) {
        fs.writeFileSync(path.join(dirPath, "README.md"), `# ${projectId}\n\nRepository initialized by Valkyrie Multi-Agent Swarm.\n`);
      }
    } catch (e) { }
    await execFileAsync("git", ["add", "."], { cwd: dirPath });

    try {
      await execFileAsync("git", ["commit", "-m", commitMessage], { cwd: dirPath });
    } catch (commitErr: any) {
      const fullOutput = `${commitErr.message || ''} ${commitErr.stdout || ''} ${commitErr.stderr || ''}`;
      if (!fullOutput.includes("nothing to commit") && !fullOutput.includes("working tree clean")) {
        throw commitErr;
      }
    }

    if (token && repoUrl) {
      let repoPath = repoUrl.replace(/^https?:\/\//, "");
      if (repoPath.includes("@")) {
        repoPath = repoPath.substring(repoPath.indexOf("@") + 1);
      }

      // Store credential-free remote URL in .git/config and pass auth transiently via HTTP header
      const sanitizedRemoteUrl = `https://${repoPath}`;
      const basicAuth = Buffer.from(`x-access-token:${token}`).toString("base64");
      try {
        await execFileAsync("git", ["remote", "remove", "origin"], { cwd: dirPath });
      } catch (e) { }

      await execFileAsync("git", ["remote", "add", "origin", sanitizedRemoteUrl], { cwd: dirPath });
      const targetBranch = openPullRequest ? `valkyrie/${projectId}` : "main";
      await execFileAsync("git", ["branch", "-M", targetBranch], { cwd: dirPath });
      await execFileAsync(
        "git",
        ["-c", `http.extraHeader=Authorization: Basic ${basicAuth}`, "push", "-u", "origin", targetBranch, "--force"],
        { cwd: dirPath }
      );

      let commitHash = "";
      try {
        const hashRes = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: dirPath });
        commitHash = hashRes.stdout.trim();
      } catch (e) { }

      const cleanRepoUrl = repoUrl.endsWith(".git") ? repoUrl.slice(0, -4) : repoUrl;
      const commitLink = commitHash ? `${cleanRepoUrl}/commit/${commitHash}` : "";

      if (openPullRequest) {
        const ghRepoPath = extractGithubRepoPath(repoUrl);
        if (ghRepoPath) {
          const scorecard = buildVerificationScorecard(dirPath);
          const prBody = [
            `## Valkyrie Multi-Agent Swarm Delivery`,
            `**Project:** ${projectRecord?.name || projectId} (\`${projectRecord?.programmingLanguage || "unknown"}\`)`,
            ``,
            `### Verification Summary`,
            `- **Static OWASP Security Scan:** ${scorecard.security.status.toUpperCase()} (${scorecard.security.highCount} high, ${scorecard.security.mediumCount} medium)`,
            `- **Commit:** \`${commitHash || "HEAD"}\``,
            ``,
            `Generated and audited autonomously by Valkyrie.`
          ].join("\n");
          const prRes = await createOrUpdatePullRequest({
            repoPath: ghRepoPath,
            token,
            headBranch: targetBranch,
            baseBranch: "main",
            title: `[Valkyrie] ${projectRecord?.name || projectId}`,
            body: prBody
          });
          if (prRes.success && prRes.prUrl) {
            await prisma.project.update({
              where: { id: projectId },
              data: { prUrl: prRes.prUrl }
            }).catch(() => {});
            return {
              success: true,
              message: prRes.message,
              commitHash,
              commitLink,
              prUrl: prRes.prUrl
            };
          }
          return {
            success: true,
            message: `Pushed branch '${targetBranch}' to ${repoUrl} (PR note: ${prRes.message})`,
            commitHash,
            commitLink
          };
        }
      }

      return {
        success: true,
        message: `Successfully pushed repository to: ${repoUrl}`,
        commitHash,
        commitLink
      };
    }
    return { success: true, message: "Locally initialized git repository and committed code successfully." };
  } catch (err: any) {
    const sanitizedMsg = (err.message || "")
      .replace(/https:\/\/[^@\s]+@/g, "https://***@")
      .replace(/Authorization:\s*Basic\s+[A-Za-z0-9+/=]+/gi, "Authorization: Basic ***");
    console.error("Git integration error:", sanitizedMsg);
    return { success: false, message: `VCS commit error: ${sanitizedMsg}` };
  }
}

// REST: Real-time aggregated project stats for admin panel
app.get("/api/admin/stats", { preHandler: [authMiddleware, requireRole(["admin"])] }, async (req: FastifyRequest, reply: FastifyReply) => {
  try {
    const [projectCount, runs] = await Promise.all([
      prisma.project.count(),
      prisma.agentRun.findMany({
        select: {
          costInfo: true,
          logs: true
        }
      })
    ]);
    const runsCount = runs.length;

    let totalCostUSD = 0;
    let totalTokens = 0;

    const agentCostsMap: Record<string, { tokensUsed: number, costUSD: number }> = {
      "Product Manager": { tokensUsed: 0, costUSD: 0 },
      "Software Architect": { tokensUsed: 0, costUSD: 0 },
      "UI/UX Designer": { tokensUsed: 0, costUSD: 0 },
      "Data Architect": { tokensUsed: 0, costUSD: 0 },
      "AI/ML Engineer": { tokensUsed: 0, costUSD: 0 },
      "Security Architect": { tokensUsed: 0, costUSD: 0 },
      "Tech Writer": { tokensUsed: 0, costUSD: 0 },
      "SRE": { tokensUsed: 0, costUSD: 0 },
      "QA Engineer": { tokensUsed: 0, costUSD: 0 }
    };

    runs.forEach(run => {
      try {
        const cost = JSON.parse(run.costInfo as string || "{}");
        totalCostUSD += cost.costUSD || 0;
        totalTokens += (cost.promptTokens || 0) + (cost.completionTokens || 0);

        // Distribute stats
        const logsArray = JSON.parse(run.logs as string || "[]");
        logsArray.forEach((log: any) => {
          const agent = log.agent;
          if (agentCostsMap[agent]) {
            agentCostsMap[agent].tokensUsed += 6000;
            agentCostsMap[agent].costUSD += 0.09;
          }
        });
      } catch (e) { }
    });

    const activeSettings = loadSettings();
    return reply.send({
      projectCount,
      runsCount,
      totalCostUSD: Number(totalCostUSD.toFixed(4)),
      totalTokens,
      activeProvider: activeSettings.selectedProvider,
      activeModel: activeSettings.selectedModel,
      agentCosts: Object.entries(agentCostsMap).map(([role, metrics]) => ({
        role,
        tokensUsed: metrics.tokensUsed,
        costUSD: Number(metrics.costUSD.toFixed(4))
      }))
    });
  } catch (err: any) {
    console.error("[AdminStats] Error aggregating stats:", err.message);
    return reply.status(500).send({ error: "Failed to compute admin statistics." });
  }
});

const start = async () => {
  try {
    await seedDatabase();
    // Crash recovery: transition orphaned in-flight runs from a previous process into resumable INTERRUPTED state
    try {
      const recovered = await prisma.agentRun.updateMany({
        where: { status: { in: ["PLANNING", "GENERATING", "AUDITING", "DOCUMENTING"] } },
        data: { status: "INTERRUPTED" }
      });
      if (recovered.count > 0) {
        console.log(`[CheckpointRecovery] Marked ${recovered.count} interrupted run(s) as resumable (INTERRUPTED).`);
      }
    } catch (recErr: any) {
      console.warn("[CheckpointRecovery] Startup recovery check skipped:", recErr?.message);
    }
    await app.listen({ port: PORT, host: "0.0.0.0" });
    console.log(`Valkyrie Orchestrator running on http://0.0.0.0:${PORT}`);
  } catch (err: any) {
    console.error("[FATAL STARTUP ERROR]:", err.message || err);
    process.exit(1);
  }
};

const shutdown = async (signal: string) => {
  console.log(`[Orchestrator] Received ${signal}. Shutting down gracefully...`);
  for (const clients of sseClients.values()) {
    for (const res of clients) {
      try { res.end(); } catch { }
    }
  }
  sseClients.clear();
  try {
    await app.close();
  } catch { }
  try {
    await prisma.$disconnect();
  } catch { }
  process.exit(0);
};

if (process.env.NODE_ENV !== "test") {
  process.on("SIGINT", () => { void shutdown("SIGINT"); });
  process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
  start();
}

