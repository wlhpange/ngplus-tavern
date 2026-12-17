import { NextResponse } from "next/server";
import { bootstrap } from "@/server/bootstrap";

export const dynamic = "force-dynamic";

/** 本地桌面壳健康检查：确认服务已就绪且数据库可访问。 */
export async function GET() {
  try {
    const { db, userId } = bootstrap();
    return NextResponse.json({ ok: true, service: "ngplus-guild", userId: Boolean(userId), db: Boolean(db), time: Date.now() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "unavailable" }, { status: 503 });
  }
}
