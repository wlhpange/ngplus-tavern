#!/usr/bin/env python3
"""Deterministic demo data for the native app's visual QA / screenshots.

Usage: python3 scripts/seed-demo.py /path/to/data-dir
It only touches the given database; never the real data directory.
"""
import json
import random
import sqlite3
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

DB = Path(sys.argv[1]) / "ngplus.db" if len(sys.argv) > 1 and Path(sys.argv[1]).is_dir() else Path(sys.argv[1] if len(sys.argv) > 1 else "ngplus.db")
if not DB.exists():
    raise SystemExit(f"database not found: {DB}")

con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row
cur = con.cursor()
now = datetime.now(timezone.utc)
now_ms = int(now.timestamp() * 1000)

def ms(dt):
    return int(dt.timestamp() * 1000)

def uid(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:12]}"

def j(value):
    return json.dumps(value, ensure_ascii=False)

# clean demo-owned tables
for table in ["quests", "settlement_log", "chat_log", "chat_sessions", "memory", "world_book_entries",
              "world_books", "master_world_books", "items", "user_skills", "titles", "master_affinity"]:
    cur.execute(f"DELETE FROM {table}")

# core account
cur.execute("INSERT OR IGNORE INTO users (id, created_at) VALUES ('local_user', ?)", (now_ms,))
cur.execute("INSERT OR IGNORE INTO saves (id, user_id, active_master_id, chat_master_id, onboarded_at, created_at) VALUES ('save_local_user','local_user','master_vila',NULL,?,?)", (now_ms, now_ms))
cur.execute("UPDATE saves SET active_master_id='master_vila', chat_master_id=NULL, onboarded_at=? WHERE user_id='local_user'", (now_ms,))
cur.execute("""UPDATE character SET total_xp=3620, gold=1350,
    vitality_xp=640, mind_xp=520, willpower_xp=430, wealth_xp=350, social_xp=280, creativity_xp=760
    WHERE user_id='local_user'""")
if cur.rowcount == 0:
    cur.execute("""INSERT INTO character (user_id,total_xp,gold,vitality_xp,mind_xp,willpower_xp,wealth_xp,social_xp,creativity_xp)
        VALUES ('local_user',3620,1350,640,520,430,350,280,760)""")

# sprites for the four official masters
def desc(body, head, face, hair, top, bottom, shoes, colors):
    return {
        "bodyType": body,
        "items": {"body": "body", "head": head, "face": face, "hair": hair, "top": top, "bottom": bottom, "shoes": shoes},
        "colors": colors,
    }

sprites = {
    "master_vila": desc("female", "heads_human_female", "face_happy2", "hair_high_ponytail", "torso_clothes_longsleeve2_cardigan", "legs_pants", "feet_boots_fold", {"body":"light","hair":"chestnut","cloth":"purple","eye":"green"}),
    "master_galo": desc("male", "heads_human_male", "face_neutral", "hair_buzzcut", "torso_clothes_longsleeve2", "legs_pants2", "feet_boots_basic", {"body":"amber","hair":"dark_brown","cloth":"slate","eye":"brown"}),
    "master_lain": desc("male", "heads_human_male", "face_happy", "hair_page", "torso_clothes_longsleeve2_cardigan", "legs_formal", "feet_shoes_revised", {"body":"light","hair":"blonde","cloth":"teal","eye":"purple"}),
    "master_mo": desc("male", "heads_human_male_gaunt", "face_neutral", "hair_long_tied", "torso_clothes_longsleeve2_buttoned", "legs_formal_striped", "feet_shoes_basic", {"body":"taupe","hair":"black","cloth":"charcoal","eye":"gray"}),
}
for mid, sprite in sprites.items():
    cur.execute("UPDATE masters SET sprite=? WHERE id=?", (j(sprite), mid))

# affinity
for mid, points, stage in [("master_vila", 58, 2), ("master_galo", 12, 1), ("master_lain", 26, 2), ("master_mo", 4, 1)]:
    cur.execute("INSERT INTO master_affinity (id,user_id,master_id,points,stage,updated_at) VALUES (?,?,?,?,?,?)",
                (uid("aff"), "local_user", mid, points, stage, now_ms))

# ---------- quests ----------
mainline_id = "demo_mainline_room"
active1 = "demo_q_active_reading"
active2 = "demo_q_active_water"
proposed = "demo_q_proposed_letter"
overdue = "demo_q_overdue_mail"
done1 = "demo_q_done_desk"
done2 = "demo_q_done_light"
done3 = "demo_q_done_plant"
done4 = "demo_q_done_bills"
old_done = "demo_q_done_old"

quests = [
    (mainline_id, "重新开始的一间屋子", "把住的地方变成愿意坐下来的地方。不是一次大扫除，是让房间慢慢长出你的痕迹。",
     "mainline", "creativity", 1.0, None, None, "主线由协会按你想做的事锻造；属性按任务重心分流。", "life", 0, 2.0, "active", 0, 0, None, None, None, ms(now - timedelta(days=5)), None),
    (active1, "23:30 前放下手机，读十页书", "把睡前的一小时从屏幕手里拿回来。读完就睡，不补明天的账。",
     "daily", "willpower", 1.0, "mind", 0.4, "主属性看自控，辅属性看阅读带来的心智积累。", "rest", 0, 1.2, "active", 4, 0, ms(now - timedelta(days=1, hours=1)), ms(now.replace(hour=15, minute=30, second=0, microsecond=0) + timedelta(days=1)), None, ms(now - timedelta(days=6)), None),
    (active2, "清晨第一杯水", "醒来先喝水，再碰手机。身体比日程先开机。", "daily", "vitality", 0.8, "willpower", 0.3, "简单的身体照顾；需要一点点意志。", "health", 1, 1.0, "active", 3, 0, ms(now - timedelta(hours=12)), ms(now.replace(hour=15, minute=30, second=0, microsecond=0) + timedelta(days=1)), None, ms(now - timedelta(days=7)), None),
    (proposed, "给很久没联系的朋友写一封信", "不解释断联，也不要求回复。只是把那句「我还记得你」寄出去。", "once", "social", 1.0, "creativity", 0.5, "这是社交属性的委托，表达方式也算创作。", "relation", 0, 2.0, "proposed", 0, 0, None, None, None, ms(now - timedelta(hours=6)), None),
    (overdue, "把积压的邮件清到 0", "只处理需要回复的，其余的归档。不要重读旧情绪。", "daily", "mind", 1.0, "willpower", 0.5, "信息整理是心智任务，抵抗旧情绪需要意志。", "work", 0, 1.4, "overdue", 2, 0, ms(now - timedelta(days=2)), ms(now - timedelta(days=1, hours=8)), None, ms(now - timedelta(days=8)), None),
    (done1, "把书桌收拾干净，写下第一行字", "把桌面清出 40 厘米的空白，然后坐下来写第一句。", "once", "creativity", 1.0, "mind", 0.6, "清理是为创造腾位置，所以主创造辅心智。", "life", 0, 1.5, "completed", 0, 0, None, None, None, ms(now - timedelta(days=2)), ms(now - timedelta(hours=3))),
    (done2, "在 23:30 前熄灯", "灯关了，事情也不会跑。把明天留给明天。", "daily", "willpower", 1.0, "vitality", 0.4, "主意志，辅身体恢复。", "rest", 0, 1.0, "completed", 7, 0, ms(now - timedelta(days=1, hours=4)), None, None, ms(now - timedelta(days=8)), ms(now - timedelta(days=1, hours=2))),
    (done3, "给阳台的植物浇水", "不是任务，是一个小仪式。看清楚哪一盆需要多一点水。", "weekly", "vitality", 0.7, "creativity", 0.3, "照顾生命算身体与创造的交叉。", "home", 0, 0.8, "completed", 0, 0, None, None, None, ms(now - timedelta(days=9)), ms(now - timedelta(days=1, hours=6))),
    (done4, "整理本月账单", "把每一笔都看清楚，别让数字替你焦虑。", "once", "wealth", 1.0, "mind", 0.5, "财务整理是知识型心智任务。", "work", 0, 1.2, "completed", 0, 0, None, None, None, ms(now - timedelta(days=3)), ms(now - timedelta(days=2, hours=2))),
    (old_done, "把旧照片全看一遍", "允许自己想念一会儿，然后继续生活。", "once", "mind", 1.0, "creativity", 0.4, "情绪整理与叙事。", "memory", 0, 1.6, "completed", 0, 0, None, None, None, ms(now - timedelta(days=17)), ms(now - timedelta(days=11))),
    # mainline milestones
    ("demo_ms_1", "清掉不再需要的东西", "从衣柜和抽屉开始，只留下仍会让你心动的东西。", "mainline_milestone", "vitality", 0.8, "mind", 0.4, "身体力行的整理。", "life", 0, 1.2, "completed", 0, 0, None, None, mainline_id, ms(now - timedelta(days=4)), ms(now - timedelta(days=3))),
    ("demo_ms_2", "给书桌留一盏灯", "让书桌成为晚上最想坐下来的地方。买一盏暖色灯，或者把旧灯擦亮。", "mainline_milestone", "creativity", 1.0, "wealth", 0.3, "为创造空间花钱，也算一种财富分配。", "life", 0, 1.6, "active", 0, 0, None, None, mainline_id, ms(now - timedelta(days=3)), None),
    ("demo_ms_3", "让房间有植物和光", "选择一种真的能照顾活的植物，放在每天都会经过的地方。", "mainline_milestone", "social", 0.5, "vitality", 0.8, "照顾他者与身体节奏。", "life", 0, 1.1, "proposed", 0, 0, None, None, mainline_id, ms(now - timedelta(days=2)), None),
]
cur.executemany("""INSERT INTO quests (id,user_id,title,description,type,primary_attr,primary_weight,secondary_attr,secondary_weight,
    attr_reason,category,checkin,difficulty,status,streak,break_streak,last_checked_at,deadline,parent_quest_id,created_at,completed_at)
    VALUES (?, 'local_user', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""", quests)

# ---------- settlements ----------
def settle(qid, title, kind, xp, gold, attr, days_ago, hours_ago=0, ratio=1.0, note=None, item=None):
    created = now - timedelta(days=days_ago, hours=hours_ago)
    adj = {"rarity": "rare" if gold > 80 else "common"}
    if ratio < 1: adj["completion_ratio_note"] = "按完成度折算"
    if note: adj["reason"] = note
    if item: adj["item_key"] = item
    cur.execute("""INSERT INTO settlement_log (id,user_id,quest_id,kind,completion_ratio,confidence,xp_awarded,gold_awarded,
        attr_split_json,adjustments_json,llm_reasoning,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (uid("st"), "local_user", qid, kind, ratio, 0.86, xp, gold, j(attr), j(adj), None, ms(created)))

settle(done1, "把书桌收拾干净，写下第一行字", "quest_complete", 96, 72, {"creativity": 64, "mind": 32}, 0, 3)
settle(done2, "在 23:30 前熄灯", "quest_complete", 78, 54, {"willpower": 56, "vitality": 22}, 1, 2)
settle(done3, "给阳台的植物浇水", "quest_complete", 42, 26, {"vitality": 28, "creativity": 14}, 1, 6)
settle(done4, "整理本月账单", "quest_complete", 58, 118, {"wealth": 38, "mind": 20}, 2, 2, item="gift_tea")
settle(old_done, "把旧照片全看一遍", "quest_complete", 88, 43, {"mind": 54, "creativity": 34}, 11)
settle(active1, "23:30 前放下手机，读十页书", "quest_complete", 34, 19, {"willpower": 24, "mind": 10}, 0, 22, ratio=0.6, note="只完成了十页里的一半，下次把书放在床头。")
settle("demo_ms_1", "清掉不再需要的东西", "quest_complete", 72, 38, {"vitality": 36, "mind": 36}, 3)
settle(None, "协会复核", "review_adjustment", 12, 0, {"creativity": 12}, 0, 1, note="复核追加：第一行字写得比预计更完整。")
settle(None, "手绘星图", "purchase", 0, -1200, {}, 5)
settle(None, "一盏热茶", "gift", 0, -50, {}, 6, note="交情更进一步")

# ---------- skills / titles / items ----------
for key, when in [("early_bird", 4), ("checkin_boon", 3)]:
    cur.execute("INSERT INTO user_skills (id,user_id,skill_key,unlocked_at) VALUES (?,?,?,?)", (uid("sk"), "local_user", key, ms(now - timedelta(days=when))))
for key, when in [("rank_e", 20), ("streak_7", 1), ("attr_creativity_3", 2)]:
    cur.execute("INSERT INTO titles (id,user_id,title_key,granted_at) VALUES (?,?,?,?)", (uid("ti"), "local_user", key, ms(now - timedelta(days=when))))
for key, count in [("rest_scroll", 1), ("gift_tea", 2), ("gift_book", 1)]:
    cur.execute("INSERT INTO items (id,user_id,item_key,count) VALUES (?,?,?,?)", (uid("it"), "local_user", key, count))

# ---------- chat sessions + log ----------
chat_session_id = "demo_session_letter"
chat_session2_id = "demo_session_tea"
cur.execute("INSERT INTO chat_sessions (id,user_id,master_id,title,scene,created_at,updated_at,archived_at) VALUES (?,?,?,?,?,?,?,NULL)",
            (chat_session_id, "local_user", "master_vila", "关于那封没寄出的信", None, ms(now - timedelta(days=2)), ms(now - timedelta(hours=18))))
cur.execute("INSERT INTO chat_sessions (id,user_id,master_id,title,scene,created_at,updated_at,archived_at) VALUES (?,?,?,?,?,?,?,NULL)",
            (chat_session2_id, "local_user", "master_vila", "雨夜的茶会", None, ms(now - timedelta(days=8)), ms(now - timedelta(days=7))))

def chat(role, content, minutes_ago, mode, session=None):
    cur.execute("INSERT INTO chat_log (id,user_id,role,content,master_id,mode,session_id,created_at) VALUES (?,?,?,?,?,?,?,?)",
                (uid("cl"), "local_user", role, content, "master_vila", mode, session, ms(now - timedelta(minutes=minutes_ago))))

# quest mode, recent
chat("user", "今天把书桌清出来了，扔掉两袋东西。然后真的坐下来写了第一行字。", 186, "quest")
chat("master", "哟，好家伙。\n\n桌面上那 40 厘米的空白，是你自己给自己留的。第一行字写了什么？愿意念给我听就念，不愿意就收着。\n\n这单我按「创造」主属性、辅一点「心智」给你记。", 184, "quest")
chat("user", "就一句：这次不急着证明什么。", 181, "quest")
chat("master", "好句子。\n\n**+96 XP，+72 金币** 已经入账。今晚不必再证明什么，去把灯关了。\n\n明天要是还想继续，我们就把主线下一盏灯点亮。", 179, "quest")
chat("user", "对了，那个每天 23:30 放下手机的任务，我昨天只完成了六成。", 92, "quest")
chat("master", "记你六成，不记你失败。\n\n**按完成度折算入账**：+34 XP，+19 金币。下次把书放到床头，离手近一点；人不容易对抗距离。\n\n要不要我把「睡前阅读」改成更小的一步？", 90, "quest")
chat("user", "不用，我想先按现在的来。", 88, "quest")
chat("master", "行。那就先按现在的来。\n\n今晚 23:30，我等你回来跟我说结果。", 86, "quest")

# chat mode, session 1
chat("master", "哟，是你啊。坐吧，茶刚沏上。今天想聊点什么？", 600, "chat", chat_session_id)
chat("user", "我想问你一件事。你抽屉里那封信，为什么一直没寄出去？", 598, "chat", chat_session_id)
chat("master", "薇拉倒茶的手停了半秒。\n\n“你倒是会挑问题。”她把茶推到你面前，没有立刻回答。\n\n“因为收信的人，可能已经不想知道我在想什么了。寄出去，是我在赌；不寄，是我在替她保管。”\n\n她笑了一下，笑意没到眼睛：“你看，人有时候连一封信都不敢交给别人。”", 596, "chat", chat_session_id)
chat("user", "那你会后悔吗？", 590, "chat", chat_session_id)
chat("master", "“后悔啊。”她说得很轻，“但不是因为没寄。是因为我还在拿‘以后’骗自己。”\n\n她抬眼看你：“别说我了。你心里有没有一封没寄出去的信？”", 588, "chat", chat_session_id)
chat("user", "可能有一封。写给以前的自己。", 570, "chat", chat_session_id)
chat("master", "薇拉把窗推开一点，夜风带着雨后潮湿的味道进来。\n\n“那封可以慢点写。以前的你又不赶时间。”\n\n她把灯芯调暗了一点：“今晚就这样坐着也行。不用把每件事都说完。”", 568, "chat", chat_session_id)

# chat mode, session 2
chat("master", "门铃响了一声。薇拉从账本上抬起头：「哟，稀客。外面冷吧？进来烤烤火。」", 11500, "chat", chat_session2_id)
chat("user", "今天下雨，突然想来坐一会儿。", 11490, "chat", chat_session2_id)
chat("master", "「坐吧。雨天适合什么都不做。」\n\n她往炉子里添了一块柴，火光把她的侧脸照得暖了一点。\n\n「协会今天没有委托。只有一壶茶，和一个愿意听你说话的人。」", 11480, "chat", chat_session2_id)

# ---------- memory ----------
memories = [
    ("profile", "你是一个想重新开始的人。最近在整理房间，也在整理过去的生活。"),
    ("preference", "你不喜欢被追问时立刻回答；需要先安静一会儿，再自己说出口。"),
    ("preference", "你喜欢雨天、热茶，还有书桌上有足够大的空白。"),
    ("event", "你把积压半个月的书桌清出来了，扔掉两袋东西，并写下第一行字：这次不急着证明什么。"),
    ("goal", "你想让住的地方变成愿意坐下来的地方。当前主线：重新开始的一间屋子。"),
    ("relationship", "你愿意在会长面前承认自己只完成了六成。"),
]
for cat, content in memories:
    cur.execute("INSERT INTO memory (id,user_id,master_id,session_id,category,content,enabled,created_at) VALUES (?,?,?,?,?,?,?,?)",
                (uid("me"), "local_user", "master_vila", None, cat, content, 1, ms(now - timedelta(days=2))))
for cat, content in [("story", "你问起了那封没寄出的信。会长没有把故事讲完。"), ("event", "雨夜里你在协会坐了一会儿，没有谈委托。")]:
    cur.execute("INSERT INTO memory (id,user_id,master_id,session_id,category,content,enabled,created_at) VALUES (?,?,?,?,?,?,?,?)",
                (uid("me"), "local_user", "master_vila", chat_session_id, cat, content, 1, ms(now - timedelta(hours=9))))

# ---------- worldbooks ----------
book1 = "demo_book_guild"
book2 = "demo_book_vila"
cur.execute("INSERT INTO world_books (id,user_id,name,is_global,created_at) VALUES (?,?,?,0,?)", (book1, "local_user", "协会通史", ms(now - timedelta(days=20))))
cur.execute("INSERT INTO world_books (id,user_id,name,is_global,created_at) VALUES (?,?,?,0,?)", (book2, "local_user", "薇拉的手记", ms(now - timedelta(days=14))))

def entry(book, keys, content, constant=False, order=100, position="before", role="system", depth=4):
    cur.execute("""INSERT INTO world_book_entries (id,user_id,book_id,keys,secondary_keys,content,enabled,constant,selective,
        insertion_order,position,depth,role,priority,case_sensitive,use_regex,scan_depth,extensions,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (uid("wbe"), "local_user", book, j(keys), j([]), content, 1, 1 if constant else 0, 0, order, position, depth, role, 50, 0, 0, 4, "{}", ms(now - timedelta(days=12))))

entry(book1, ["二周目协会", "协会"], "二周目协会是一间只为「想重新开始的人生」服务的小协会。没有登记表，没有口号。夜里，门总是虚掩着，灯亮着。", constant=True, order=10)
entry(book1, ["会长", "薇拉"], "现任会长薇拉，曾是被称为「S 级」的冒险者。巅峰之年突然挂剑，开了这间协会。她记得每个常客的口味，也记得谁欠自己一句解释。", order=50)
entry(book1, ["评级", "段位"], "协会的评级从 F 到 S，共七阶。突破需要累计等级，不需要缴纳任何东西。每次突破由会长在结算后亲手盖蜡封。", order=80)
entry(book2, ["信", "没寄出的信"], "薇拉的抽屉里有一封没寄出的信。收信人是谁、写了什么，她没有对任何人完整说过。", order=20)
entry(book2, ["灯", "关门"], "每年有一天，薇拉会提前关门，说是「去看一个老朋友」。那天协会的灯不亮。", order=60)
for b in [book1, book2]:
    cur.execute("INSERT INTO master_world_books (id,user_id,master_id,book_id,created_at) VALUES (?,?,?,?,?)",
                (uid("mwb"), "local_user", "master_vila", b, ms(now - timedelta(days=10))))

# settings
cur.execute("INSERT INTO app_settings (key,value,updated_at) VALUES ('rp.enabled','1',?) ON CONFLICT(key) DO UPDATE SET value='1', updated_at=excluded.updated_at", (now_ms,))

con.commit()
print(f"seeded demo database: {DB}")
for t in ["quests", "settlement_log", "chat_log", "chat_sessions", "memory", "world_books"]:
    print(f"  {t}: {cur.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0]}")
con.close()
