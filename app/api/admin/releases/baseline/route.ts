import { NextResponse } from "next/server";
import { authError, requireRole } from "@/app/api/admin/_auth";
import { setBaseline } from "@/lib/baseline";

export async function POST(request: Request) {
  const auth = await requireRole("admin");
  if (!auth.ok) return authError(auth);
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ message: "Invalid JSON body" }, { status: 400 }); }
  if (!body || typeof body !== "object") return NextResponse.json({ message: "Invalid request" }, { status: 400 });
  const { channel, releaseId } = body as Record<string, unknown>;
  if ((channel !== "dev" && channel !== "preview" && channel !== "production") || !(releaseId === null || (typeof releaseId === "string" && /^[a-zA-Z0-9-]+$/.test(releaseId)))) {
    return NextResponse.json({ message: "Provide dev/preview/production and a releaseId, or null to clear" }, { status: 400 });
  }
  try { return NextResponse.json({ channel, pointer: await setBaseline(channel, releaseId, auth.actor) }); }
  catch (error) { return NextResponse.json({ message: error instanceof Error ? error.message : "Failed to update baseline" }, { status: 500 }); }
}
