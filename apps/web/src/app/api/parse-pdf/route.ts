import { NextResponse } from "next/server";
import pdfParse from "pdf-parse";

const MAX_PDF_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json({ error: "No PDF file provided" }, { status: 400 });
    }

    if (file.size > MAX_PDF_SIZE_BYTES) {
      return NextResponse.json(
        { error: "PDF file exceeds maximum allowed size of 10 MB" },
        { status: 413 }
      );
    }

    const isPdfName = file.name.toLowerCase().endsWith(".pdf");
    const isPdfType = !file.type || file.type === "application/pdf";
    if (!isPdfName && !isPdfType) {
      return NextResponse.json({ error: "Invalid file type. Only PDF files are accepted." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    if (buffer.byteLength > MAX_PDF_SIZE_BYTES) {
      return NextResponse.json(
        { error: "PDF file exceeds maximum allowed size of 10 MB" },
        { status: 413 }
      );
    }

    // Verify PDF magic header (%PDF-)
    if (buffer.length < 5 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
      return NextResponse.json({ error: "Invalid PDF file signature." }, { status: 400 });
    }

    const pdfData = await pdfParse(buffer);

    return NextResponse.json({
      text: pdfData.text || "",
      numpages: pdfData.numpages || 1,
      info: pdfData.info
    });
  } catch (error: any) {
    console.error("[PDF Parse Error]:", error);
    return NextResponse.json(
      { error: "Failed to parse PDF document" },
      { status: 500 }
    );
  }
}
