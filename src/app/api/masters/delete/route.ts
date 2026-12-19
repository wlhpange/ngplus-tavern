import { NextRequest, NextResponse } from "next/server";
import { bootstrap } from "@/server/bootstrap";
import { archiveMaster } from "@/server/masters";

export const dynamic = "force-dynamic";

/**
 * P1 归档（软删除）自定义会长。
 * 官方会长与当前在任的会长不可删；归档时连带清除该会长的全部对话数据
 * （任务/酒馆消息、会话、记忆、好感），master 行保留仅供历史账目解析名字。
 * body.deleteDarkImages=true 时一并删除该会长的暗面时刻图库（记录 + 文件）；
 * 未传或 false 时保留，并在响应里返回删除/保留数量。
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { masterId?: string; deleteDarkImages?: boolean } | null;
  if (!body?.masterId) {
    return NextResponse.json({ error: "缺少 masterId" }, { status: 400 });
  }
  const { db, userId } = bootstrap();
  try {
    const result = archiveMaster(db, userId, body.masterId, Date.now(), {
      deleteDarkImages: body.deleteDarkImages === true,
    });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "删除失败" },
      { status: 400 },
    );
  }
}
