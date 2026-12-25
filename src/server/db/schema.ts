import { sqliteTable, text, integer, real, primaryKey, index } from "drizzle-orm/sqlite-core";

// 表结构严格对应 ；migrate.ts 中的 DDL 与本文件保持一致

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at").notNull(),
});

export const masters = sqliteTable("masters", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id"), // NULL = 官方人格
  name: text("name").notNull(),
  personaJson: text("persona_json").notNull(),
  /** P1-6 原始卡 opaque 副本（JSON；超限为省略占位对象）；只存 DB，不进提示词/渲染 */
  cardRawJson: text("card_raw_json"),
  /** P1-6 原始卡 spec：v1 / v2 / v3；NULL = 老数据/非导入 */
  cardSpec: text("card_spec"),
  /** P1-6 原始卡顶层 spec_version（字符串时）；NULL = 无 */
  cardSpecVersion: text("card_spec_version"),
  /** P1-6 导入时刻（毫秒时间戳）；NULL = 老数据/非导入 */
  cardImportedAt: integer("card_imported_at"),
  avatar: text("avatar"),
  /** 暗面立绘文件名（R18 备选肖像，存于 data/avatars/）；NULL = 未设置 */
  avatarAlt: text("avatar_alt"),
  /** 形象参数（像素小人 descriptor JSON 字符串）；NULL = 未设置 */
  sprite: text("sprite"),
  isOfficial: integer("is_official").notNull().default(0),
  /** P1 软删除：非空即已归档，从候选人列表隐藏；历史/消息仍可解析其名 */
  archivedAt: integer("archived_at"),
  createdAt: integer("created_at").notNull(),
});

export const saves = sqliteTable("saves", {
  id: text("id").primaryKey(),
  userId: text("user_id")
  .notNull()
  .references(() => users.id),
  activeMasterId: text("active_master_id").references(() => masters.id),
  /**
   * P12 聊天（酒馆）模式专用会长；NULL = 跟随 activeMasterId（两个模式同一位会长）。
   * 任务模式始终用 active_master_id。记忆按会长隔离，两者相同即自动共享记忆书。
   */
  chatMasterId: text("chat_master_id").references(() => masters.id),
  // P11：亲密度移出 saves，改为 per-master 的 master_affinity 表
  // M5 冷启动完成标记：NULL = 新用户（走三幕流程）
  onboardedAt: integer("onboarded_at"),
  createdAt: integer("created_at").notNull(),
});

export const masterHistory = sqliteTable("master_history", {
  id: text("id").primaryKey(),
  saveId: text("save_id")
  .notNull()
  .references(() => saves.id),
  masterId: text("master_id")
  .notNull()
  .references(() => masters.id),
  startedAt: integer("started_at").notNull(),
  endedAt: integer("ended_at"),
  farewellLetter: text("farewell_letter"),
});

export const quests = sqliteTable("quests", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  type: text("type", {
  enum: ["daily", "once", "weekly", "mainline", "mainline_milestone"],
  }).notNull(),
  primaryAttr: text("primary_attr", {
  enum: ["vitality", "mind", "willpower", "wealth", "social", "creativity"],
  }).notNull(),
  primaryWeight: real("primary_weight").notNull().default(1.0),
  secondaryAttr: text("secondary_attr", {
  enum: ["vitality", "mind", "willpower", "wealth", "social", "creativity"],
  }),
  secondaryWeight: real("secondary_weight"),
  attrReason: text("attr_reason"),
  // V1.5 任务类别：复核/异议管线的白名单校验依据（create_quest 落库）
  category: text("category"),
  // V1.8 签到委托（daily + 本标志）：每日首条消息由引擎自动结算，无需汇报
  checkin: integer("checkin").notNull().default(0),
  difficulty: real("difficulty").notNull().default(1.0),
  status: text("status", {
  enum: ["proposed", "active", "completed", "overdue", "abandoned", "rejected"],
  })
  .notNull()
  .default("proposed"),
  streak: integer("streak").notNull().default(0),
  // M5 断签追踪：连续断签天数（0=正常；1=已断一天，下次结算加成减半）
  breakStreak: integer("break_streak").notNull().default(0),
  // M5 逾期巡检幂等标记：最近一次断签巡检时间
  lastCheckedAt: integer("last_checked_at"),
  deadline: integer("deadline"),
  parentQuestId: text("parent_quest_id"),
  createdAt: integer("created_at").notNull(),
  completedAt: integer("completed_at"),
});

export const character = sqliteTable("character", {
  userId: text("user_id").primaryKey(),
  totalXp: integer("total_xp").notNull().default(0),
  gold: integer("gold").notNull().default(0),
  vitalityXp: integer("vitality_xp").notNull().default(0),
  mindXp: integer("mind_xp").notNull().default(0),
  willpowerXp: integer("willpower_xp").notNull().default(0),
  wealthXp: integer("wealth_xp").notNull().default(0),
  socialXp: integer("social_xp").notNull().default(0),
  creativityXp: integer("creativity_xp").notNull().default(0),
});

export const settlementLog = sqliteTable("settlement_log", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  questId: text("quest_id").references(() => quests.id),
  kind: text("kind").notNull(),
  completionRatio: real("completion_ratio"),
  confidence: real("confidence"),
  xpAwarded: integer("xp_awarded").notNull(),
  goldAwarded: integer("gold_awarded").notNull(),
  attrSplitJson: text("attr_split_json").notNull(),
  adjustmentsJson: text("adjustments_json"),
  llmReasoning: text("llm_reasoning"),
  createdAt: integer("created_at").notNull(),
});

export const memory = sqliteTable("memory", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  /**
   * P12 记忆书：条目归属的会长。
   * - session_id 为空 = 会长级「永久记忆」（任务管线写入，始终只保留一本）；
   * - session_id 非空 = 某段酒馆对话的私有记忆（各对话互不共享）。
   * NULL = 历史遗留（迁移时回填给当时在任会长）。
   */
  masterId: text("master_id"),
  /** P12 酒馆对话记忆：指向 chat_sessions.id；NULL = 会长级永久记忆 */
  sessionId: text("session_id"),
  category: text("category").notNull(),
  content: text("content").notNull(),
  /** 0 = 停用（保留在记忆书里，但不注入提示词） */
  enabled: integer("enabled").notNull().default(1),
  createdAt: integer("created_at").notNull(),
});

export const chatLog = sqliteTable("chat_log", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  role: text("role", { enum: ["user", "master", "system"] }).notNull(),
  content: text("content").notNull(),
  /** V0.5.1 该条消息由哪位会长发送（仅 role=master 时有值） */
  masterId: text("master_id"),
  /**
   * P0 对话模式：quest=任务管线（委托/结算），chat=聊天（酒馆式自由 RP）。
   * 两条流完全隔离，查询必须按 mode 过滤；亲密度是唯一的共享状态。
   */
  mode: text("mode", { enum: ["quest", "chat"] }).notNull().default("quest"),
  /**
   * P10 聊天会话：mode='chat' 时指向 chat_sessions.id；任务流恒为 NULL。
   * 同一会长可开多条互不干扰的会话。
   */
  sessionId: text("session_id"),
  createdAt: integer("created_at").notNull(),
});

/**
 * P10 聊天会话（酒馆式多会话）：同一会长可开多条独立对话。
 * 每段会话有自己的历史；scene 为后续立绘/背景预留。
 */
export const chatSessions = sqliteTable("chat_sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  /** 所属会长；换会长后旧会话仍归原会长（只在该会长任内可见） */
  masterId: text("master_id").notNull(),
  title: text("title").notNull(),
  /** 预留：场景/立绘标识（美术资产到位后使用） */
  scene: text("scene"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  /** 软删除：非空即已归档 */
  archivedAt: integer("archived_at"),
  /** 酒馆回复字数档位：1=100–1000，2=1000–2000，3=2000–5000（见 src/lib/chatReplyLength.ts） */
  replyLengthTier: integer("reply_length_tier").notNull().default(2),
  /** P2-1 显式会话变量：乐观并发版本号（每次成功写入 +1） */
  varsRevision: integer("vars_revision").notNull().default(0),
});

/**
 * P2-5 多角色群聊参与者（仅群聊会话有行）：
 * session_id + master_id 唯一；position 决定确定性轮转顺序（host 恒为 0）。
 * chat_sessions.master_id = host；单聊不写本表。
 */
export const chatGroupParticipants = sqliteTable(
  "chat_group_participants",
  {
    sessionId: text("session_id").notNull(),
    userId: text("user_id").notNull(),
    masterId: text("master_id").notNull(),
    position: integer("position").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.sessionId, t.masterId] }),
    userSessionIdx: index("idx_chat_group_participants_user_session").on(t.userId, t.sessionId),
  }),
);

/**
 * P11 亲密度（每会长一份）：只由任务页的送礼推进。
 * 与聊天（酒馆）模式解耦；换会长不清零，切回旧会长恢复原值。
 */
export const masterAffinity = sqliteTable("master_affinity", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  masterId: text("master_id").notNull(),
  points: integer("points").notNull().default(0),
  stage: integer("stage").notNull().default(1),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * 暗面场景图（独立于消息情景配图）：每点击一次「生成当前暗面」落一条，永不覆盖。
 * 图库按会长聚合（跨会话），所以「这张卡所有暗面时刻」都能回看。
 */
export const masterDarkImages = sqliteTable("master_dark_images", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  masterId: text("master_id").notNull(),
  /** 生成时所在会话（用于回溯/显示，不限制图库归属） */
  sessionId: text("session_id"),
  /** 提炼场景时依据的那条会长消息 */
  sourceMessageId: text("source_message_id"),
  /** 存于 data/dark-scenes/ 的图片文件名 */
  filename: text("filename").notNull(),
  /** 这一刻的画面描述（LLM 提炼、严格对应当前场景） */
  prompt: text("prompt").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const titles = sqliteTable("titles", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  titleKey: text("title_key").notNull(),
  grantedAt: integer("granted_at").notNull(),
});

export const items = sqliteTable("items", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  itemKey: text("item_key").notNull(),
  count: integer("count").notNull().default(0),
});

// V1.5 应用级键值设置（模型配置等）；value 由各模块自行解释
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// V1.5 异议通道留痕（：双入口收束同一条管线）
export const disputes = sqliteTable("disputes", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  settlementId: text("settlement_id")
  .notNull()
  .references(() => settlementLog.id),
  questId: text("quest_id").references(() => quests.id),
  /** 用户的主张（对话原话或任务卡按钮代发的一句话） */
  claim: text("claim").notNull(),
  status: text("status", { enum: ["open", "upheld", "rejected"] })
  .notNull()
  .default("open"),
  /** 裁决说明（复核判定器的 narrative_hint 或拒绝理由） */
  resolution: text("resolution"),
  createdAt: integer("created_at").notNull(),
  resolvedAt: integer("resolved_at"),
});

// V3 被动技能解锁记录（金币 + 等级；技能目录在 economy_config.skills）
export const userSkills = sqliteTable("user_skills", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  skillKey: text("skill_key").notNull(),
  unlockedAt: integer("unlocked_at").notNull(),
});

// V3 每日随机事件（每天至多一条；效果由各消费方读取）
export const dailyEvents = sqliteTable("daily_events", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  /** 本地日期键 YYYY-MM-DD */
  dayKey: text("day_key").notNull(),
  eventKey: text("event_key").notNull(),
  payloadJson: text("payload_json").notNull(),
  createdAt: integer("created_at").notNull(),
});

/**
 * P6 世界书书册：独立命名，可分配给多位会长（也可为全局书）。
 * - is_global=1：全局世界书（所有会长共用，唯一一本）
 * - 其余：命名书册，通过 master_world_books 分配给任意多位会长
 */
export const worldBooks = sqliteTable("world_books", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  isGlobal: integer("is_global").notNull().default(0),
  /** 书级 scan_depth；NULL = 使用默认（DEFAULT_SCAN_DEPTH） */
  scanDepth: integer("scan_depth"),
  /** 书级 token 预算；NULL = 使用默认（DEFAULT_BUDGET_TOKENS） */
  tokenBudget: integer("token_budget"),
  /** 书级递归扫描开关（1=开 0=关）；NULL = 使用默认（开） */
  recursiveScanning: integer("recursive_scanning"),
  /** P1-6 原始 character_book 书级元数据（去掉 entries 的 JSON）；NULL = 无来源元数据 */
  sourceMetaJson: text("source_meta_json"),
  createdAt: integer("created_at").notNull(),
});

/** 书册 → 会长的分配（多对多：一本书可给多个角色，一个角色可挂多本） */
export const masterWorldBooks = sqliteTable("master_world_books", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  masterId: text("master_id").notNull(),
  bookId: text("book_id").notNull(),
  createdAt: integer("created_at").notNull(),
});

/**
 * P2 世界书条目（Lorebook）：对齐 Character Card V2/V3 的 Lorebook 子集。
 * - book_id 指向 world_books（书册化后，条目归属书册而非直接归属会长）；
 * - keys / secondary_keys / extensions 以 JSON 字符串保存（SQLite 无原生数组）；
 * - 不认识的字段一律原样塞进 extensions，导出/再导入不丢失。
 */
export const worldBookEntries = sqliteTable("world_book_entries", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  /** 所属书册 id（world_books.id） */
  bookId: text("book_id").notNull(),
  /** 触发关键词（JSON 字符串数组） */
  keys: text("keys").notNull().default("[]"),
  /** 次级关键词（JSON 字符串数组，selective 时使用） */
  secondaryKeys: text("secondary_keys").notNull().default("[]"),
  content: text("content").notNull(),
  enabled: integer("enabled").notNull().default(1),
  constant: integer("constant").notNull().default(0),
  selective: integer("selective").notNull().default(0),
  insertionOrder: integer("insertion_order").notNull().default(100),
  /** before / after / at_depth */
  position: text("position").notNull().default("before"),
  /** at_depth 时插入到倒数第几条消息之前 */
  depth: integer("depth").notNull().default(4),
  /** at_depth 时的注入角色 */
  role: text("role").notNull().default("system"),
  priority: integer("priority"),
  caseSensitive: integer("case_sensitive"),
  useRegex: integer("use_regex").notNull().default(0),
  scanDepth: integer("scan_depth"),
  /** 未支持的 CC/ST 字段原样保留 */
  extensions: text("extensions").notNull().default("{}"),
  createdAt: integer("created_at").notNull(),
});

/**
 * P1-2 世界书动态语义：会话级条目状态（probability / group / sticky / cooldown / delay）。
 * 回合号 turn = 本轮生成前该会话 role='user' 的 chat 消息数（0-based，绝对回合号）。
 * 主键 (session_id, entry_id)；所有读写都同时按 user_id + session_id 过滤，防止串会话。
 */
export const worldbookSessionState = sqliteTable(
  "worldbook_session_state",
  {
    sessionId: text("session_id").notNull(),
    userId: text("user_id").notNull(),
    entryId: text("entry_id").notNull(),
    lastTriggerTurn: integer("last_trigger_turn").notNull(),
    stickyUntilTurn: integer("sticky_until_turn").notNull(),
    cooldownUntilTurn: integer("cooldown_until_turn").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.sessionId, t.entryId] }),
    userSessionIdx: index("idx_worldbook_session_state_user_session").on(t.userId, t.sessionId),
  }),
);

/**
 * P2-1 显式会话变量（按会话持久化）。
 * 所有读写同时按 user_id + session_id 过滤；value 为空串时 builtin 走 fallback。
 * source: snapshot（旧会话迁移/初始种子）| model（模型状态栏）| user（用户手动）
 */
export const chatSessionVariables = sqliteTable(
  "chat_session_variables",
  {
    sessionId: text("session_id").notNull(),
    userId: text("user_id").notNull(),
    /** P2-5 群聊发言者作用域；单聊恒为 ""（默认，schema 与旧数据一致） */
    scopeMasterId: text("scope_master_id").notNull().default(""),
    fieldKey: text("field_key").notNull(),
    value: text("value").notNull().default(""),
    source: text("source").notNull().default("snapshot"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.sessionId, t.scopeMasterId, t.fieldKey] }),
    userSessionIdx: index("idx_chat_session_variables_user_session").on(t.userId, t.sessionId),
  }),
);

/**
 * P2-2 卡内脚本显式权限：按 user_id + master_id + script_id 持久化，默认关闭（0）。
 * script_id 含来源路径/名称/内容哈希，卡内容或位置变化即为新脚本，需重新显式开启。
 */
export const tavernScriptPermissions = sqliteTable(
  "tavern_script_permissions",
  {
    userId: text("user_id").notNull(),
    masterId: text("master_id").notNull(),
    scriptId: text("script_id").notNull(),
    enabled: integer("enabled").notNull().default(0),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.masterId, t.scriptId] }),
    userMasterIdx: index("idx_tavern_script_permissions_user_master").on(t.userId, t.masterId),
  }),
);
