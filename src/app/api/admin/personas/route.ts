import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureBootstrapData, requireAuth } from "@/lib/auth";
import { invalidatePersonaOverridesCache, loadPersonaOverridesMap, PERSONAS } from "@/lib/personas";

const validPersonaIds = new Set(PERSONAS.map((p) => p.id));

const updatePersonaSchema = z.object({
  personaId: z.string().min(1),
  customInstructions: z.string().max(8000).default(""),
  temperature: z.number().min(0).max(1).nullable().optional(),
  modelTier: z.enum(["reasoning", "coding", "fast"]).nullable().optional(),
  modelOverride: z.string().trim().max(120).optional().default(""),
  enabled: z.boolean().default(true),
});

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const overrides = await loadPersonaOverridesMap(true);

  return NextResponse.json(
    PERSONAS.map((p) => {
      const ov = overrides.get(p.id);
      return {
        id: p.id,
        name: p.name,
        stage: p.stage,
        description: p.description,
        defaultTemperature: p.temperature,
        defaultTier: p.defaultTier,
        customInstructions: ov?.customInstructions || "",
        temperature: ov?.temperature ?? null,
        modelTier: ov?.modelTier ?? null,
        modelOverride: ov?.modelOverride || "",
        enabled: ov ? ov.enabled : true,
      };
    })
  );
}

export async function PUT(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = updatePersonaSchema.safeParse(raw);
  if (!parsed.success || !validPersonaIds.has(parsed.data.personaId)) {
    return NextResponse.json({ error: "Invalid persona configuration payload." }, { status: 400 });
  }

  const data = parsed.data;
  const saved = await prisma.personaOverride.upsert({
    where: { personaId: data.personaId },
    update: {
      customInstructions: data.customInstructions.trim(),
      temperature: data.temperature ?? null,
      modelTier: data.modelTier ?? null,
      modelOverride: data.modelOverride.trim(),
      enabled: data.enabled,
    },
    create: {
      personaId: data.personaId,
      customInstructions: data.customInstructions.trim(),
      temperature: data.temperature ?? null,
      modelTier: data.modelTier ?? null,
      modelOverride: data.modelOverride.trim(),
      enabled: data.enabled,
    },
  });

  invalidatePersonaOverridesCache();
  return NextResponse.json({ success: true, override: saved });
}
