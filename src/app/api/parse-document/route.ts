import { NextResponse } from "next/server";
import pdfParse from "pdf-parse";
import { requireAuth } from "@/lib/auth";

// Stay safely inside Vercel Serverless 4.5 MB request body limit
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const ALLOWED_TEXT_EXTS = new Set([".md", ".txt", ".yaml", ".yml", ".json", ".mmd", ".sql", ".proto", ".graphql"]);

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if ("errorResponse" in auth) return auth.errorResponse;

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json({ error: "No specification file provided." }, { status: 400 });
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "File exceeds the 4 MB serverless upload limit. Trim or split larger PDFs." },
        { status: 413 }
      );
    }

    const lowerName = file.name.toLowerCase();
    const dotIdx = lowerName.lastIndexOf(".");
    const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : "";
    const buffer = Buffer.from(await file.arrayBuffer());

    if (buffer.byteLength > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: "File exceeds 4 MB limit." }, { status: 413 });
    }

    if (ext === ".pdf" || file.type === "application/pdf") {
      if (buffer.length < 5 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
        return NextResponse.json({ error: "Invalid PDF file signature." }, { status: 400 });
      }
      const pdfData = await pdfParse(buffer);
      return NextResponse.json({
        name: file.name,
        text: (pdfData.text || "").slice(0, 100_000),
        pages: pdfData.numpages || 1,
      });
    }

    if (ALLOWED_TEXT_EXTS.has(ext) || file.type.startsWith("text/")) {
      return NextResponse.json({
        name: file.name,
        text: buffer.toString("utf-8").slice(0, 100_000),
        pages: 1,
      });
    }

    return NextResponse.json(
      { error: "Unsupported format. Upload .pdf, .md, .txt, .yaml, .json, .mmd, .sql, or .proto." },
      { status: 400 }
    );
  } catch (err) {
    console.error("[ParseDocument] Error:", err);
    return NextResponse.json({ error: "Failed to parse specification document." }, { status: 500 });
  }
}
