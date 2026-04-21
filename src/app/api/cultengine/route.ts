import { NextRequest, NextResponse } from "next/server";

const CULTENGINE_URL = process.env.CULTENGINE_SUPABASE_URL;
const CULTENGINE_KEY = process.env.CULTENGINE_SUPABASE_KEY;

const ALLOWED_TABLES = new Set([
  "prompt_portal_nano_banana",
  "mega_prompts_database_ai_images",
  "prompt_generators_pg_ai_images",
  "ai_video_engine_ai_video_prompts",
  "viral_seed_bank",
  "content_king_seo",
  "mega_prompts_database_social_mediayoutube",
]);

export async function GET(req: NextRequest) {
  if (!CULTENGINE_URL || !CULTENGINE_KEY) {
    return NextResponse.json(
      { error: "CultEngine credentials not configured" },
      { status: 500 },
    );
  }

  const { searchParams } = req.nextUrl;
  const table = searchParams.get("table");
  const category = searchParams.get("category");
  const limit = Math.min(
    Math.max(parseInt(searchParams.get("limit") ?? "10", 10) || 10, 1),
    500,
  );

  if (!table) {
    return NextResponse.json(
      {
        error: "Missing required query param: table",
        allowed_tables: Array.from(ALLOWED_TABLES),
      },
      { status: 400 },
    );
  }

  if (!ALLOWED_TABLES.has(table)) {
    return NextResponse.json(
      {
        error: `Table "${table}" is not allowed`,
        allowed_tables: Array.from(ALLOWED_TABLES),
      },
      { status: 400 },
    );
  }

  // Build Supabase REST URL
  const url = new URL(`${CULTENGINE_URL}/rest/v1/${table}`);
  url.searchParams.set("select", "*");
  url.searchParams.set("limit", String(limit));

  if (category) {
    url.searchParams.set("category", `eq.${category}`);
  }

  try {
    const res = await fetch(url.toString(), {
      headers: {
        apikey: CULTENGINE_KEY,
        Authorization: `Bearer ${CULTENGINE_KEY}`,
        "Content-Type": "application/json",
      },
    });

    if (!res.ok) {
      const body = await res.text();
      return NextResponse.json(
        { error: "Supabase query failed", status: res.status, detail: body },
        { status: res.status },
      );
    }

    const data = await res.json();
    return NextResponse.json({ table, count: data.length, data });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "Failed to fetch from CultEngine", detail: message },
      { status: 502 },
    );
  }
}
