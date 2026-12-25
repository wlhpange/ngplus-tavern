import { describe, it, expect } from "vitest";
import {
  STATUS_FALLBACKS,
  STATUS_PLACEHOLDER_KEYS,
  extractStatusSnapshot,
  fillStatusPlaceholders,
  hasStatusData,
  isStatusFallbackValue,
  mergeStatusSnapshots,
} from "../../src/lib/tavern/status";

const LOC = "圣魂村，觉醒仪式现场";
const CHAR_STATUS = "六岁，即将觉醒武魂。精神饱满，对未来充满期待。";
const SYSTEM_STATUS = "已激活，新手礼包已领取。";

/** 真实卡片（斗罗：神级金词条）状态栏 HTML 的等价缩样：带 style、CRLF、嵌套。 */
const STATUS_HTML = [
  '<div id="stci_user_container" style="background-color: #4a5463; border-radius: 10px; color: #ffffff;">',
  '<details open>',
  '    <summary style="font-size: 1.2em;">👑 {{user}}\'s Status 👑</summary>',
  '    <div id="stci_user_stats_content" style="border-top: 2px solid #636e7e; padding-top: 10px;">',
  '        <ul style="list-style-type: none; padding-left: 0;">',
  '            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">名字:</strong> <span style="background-color: #596575;">{{user}}</span></li>',
  '            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">地点:</strong> <span style="background-color: #596575; padding: 2px 6px;">圣魂村，觉醒仪式现场</span></li>',
  '            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">当前状态:</strong> <span style="background-color: #596575;">六岁，即将觉醒武魂。精神饱满，对未来充满期待。</span></li>',
  '            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">系统状态:</strong> <span style="background-color: #596575;">已激活，新手礼包已领取。</span></li>',
  '            <li style="margin-bottom: 8px;"><strong style="color: #f7c579;">持有词条:</strong>',
  '                <ul style="margin-top: 5px; padding-left: 20px; list-style-type: \'🌟\';">',
  '                    <li><span style="color: #e6a23c; font-weight: bold;">[被动] 保底升级:</span> 每三个月无条件提升一级。</li>',
  '                </ul>',
  '            </li>',
  '            <li style="margin-bottom: 8px;"><strong style="color: #f7c5_79;">装备/物品:</strong>',
  '                <ul style="margin-top: 5px; padding-left: 20px; list-style-type: \'📦\';">',
  '                    <li><span style="color: #909399;">[武魂] 词条收录袋 (未激活)</span></li>',
  '                    <li><span style="color: #67c23a;">[道具] 神赐魂环 x1 (可随时使用)</span></li>',
  '                </ul>',
  '            </li>',
  '        </ul>',
  '    </div>',
  '</details>',
  '</div>',
  '',
  '<div id="stci_others_container" style="background-color: #4a5463;">',
  '<details>',
  '    <summary>🎭 在场其他人物 🎭</summary>',
  '    <div id="stci_others_content" style="border-top: 2px solid #636e7e; padding-top: 10px;">',
  '        <div class="character-entry" style="margin-bottom: 15px;">',
  '            <p style="margin: 0;"><strong style="color: #f7c579;">老杰克:</strong> <span style="background-color: #596575;">圣魂村村长。正慈祥地催促着你，眼神里充满了期待。</span></p>',
  '        </div>',
  '        <div class="character-entry" style="margin-bottom: 15px;">',
  '            <div class="character-entry-inner">',
  '                <p style="margin: 0;"><strong style="color: #f7c579;">唐三:</strong> <span>双生武魂。似乎对你有些好奇。</span></p>',
  '            </div>',
  '        </div>',
  '    </div>',
  '</details>',
  '</div>',
].join("\r\n");

/** 真实 first_mes 的状态栏模板：六个占位符待填。 */
const GREETING_TEMPLATE = [
  "*（你睁开眼睛。）*",
  '<div id="stci_user_container" style="background-color: #4a5463;">',
  '<details open>',
  '    <summary>👑 {{user}}\'s Status 👑</summary>',
  '    <div id="stci_user_stats_content">',
  '        <ul>',
  '            <li><strong style="color: #f7c579;">地点:</strong> <span style="background-color: #596575;">{{char_loc}}</span></li>',
  '            <li><strong style="color: #f7c579;">当前状态:</strong> <span>{{char_status}}</span></li>',
  '            <li><strong style="color: #f7c579;">系统状态:</strong> <span>{{system_status}}</span></li>',
  '            <li><strong style="color: #f7c579;">持有词条:</strong>',
  '                <ul style="margin-top: 5px;">',
  "                    {{user_traits}}",
  "                </ul>",
  "            </li>",
  '            <li><strong style="color: #f7c579;">装备/物品:</strong>',
  '                <ul style="margin-top: 5px;">',
  "                    {{user_inventory}}",
  "                </ul>",
  "            </li>",
  "        </ul>",
  "    </div>",
  "</details>",
  "</div>",
  "",
  '<div id="stci_others_container">',
  "<details>",
  '    <div id="stci_others_content" style="border-top: 2px solid #636e7e;">',
  "        {{other_characters_status}}",
  "    </div>",
  "</details>",
  "</div>",
  "<!-- 模板：",
  '<div class="character-entry"><p><strong>[角色名]:</strong> <span>[状态]</span></p></div>',
  "-->",
].join("\n");

describe("extractStatusSnapshot · 真实状态栏 HTML", () => {
  it("提取三个简单字段 + 两个列表 + 嵌套 div 的在场人物", () => {
    const snap = extractStatusSnapshot(STATUS_HTML);
    expect(snap.char_loc).toBe(LOC);
    expect(snap.char_status).toBe(CHAR_STATUS);
    expect(snap.system_status).toBe(SYSTEM_STATUS);

    expect(snap.user_traits).toContain("[被动] 保底升级");
    expect(snap.user_traits?.startsWith("<li>")).toBe(true);
    expect(snap.user_traits?.endsWith("</li>")).toBe(true);
    expect(snap.user_traits).not.toContain("<ul");

    expect(snap.user_inventory).toContain("词条收录袋");
    expect(snap.user_inventory).toContain("神赐魂环");
    expect(snap.user_inventory).toContain("<li>");
    expect(snap.user_inventory).not.toContain("<ul");

    expect(snap.other_characters_status).toContain("老杰克");
    expect(snap.other_characters_status).toContain("唐三");
    // 嵌套 div 完整保留（标签计数配对，不会在第一个 </div> 截断）
    expect(snap.other_characters_status).toContain("character-entry-inner");
    expect(snap.other_characters_status).toContain("双生武魂。似乎对你有些好奇。");
    expect(snap.other_characters_status?.match(/<div class="character-entry"/g)).toHaveLength(2);
    // 不含外层容器本身
    expect(snap.other_characters_status).not.toContain("stci_others_content");
  });

  it("CRLF 被折叠：简单字段不含换行，列表 HTML 保留 <li>", () => {
    expect(STATUS_HTML).toContain("\r\n");
    const snap = extractStatusSnapshot(STATUS_HTML);
    expect(snap.char_loc).not.toMatch(/[\r\n]/);
    expect(snap.user_traits).toContain("<li>");
    // 列表 / 在场人物是原始内部 HTML，只 trim，内部换行保留
    expect(snap.other_characters_status).toContain("\r\n");
  });

  it("属性顺序可变、全角/半角冒号、冒号在 strong 外、连续空白折叠", () => {
    const html = [
      '<li class="a"><span>ignored</span><strong data-x="1">地点：</strong>  <span data-a="b">\n  新   地点\n</span></li>',
      '<li style="x"><strong>当前状态</strong>：<span>平 安</span></li>',
      '<li><strong style="x">系统状态 :</strong><span> 正常 </span></li>',
      '<li><strong>物品／装备:</strong><ul><li>长剑</li></ul></li>',
    ].join("\r\n");
    const snap = extractStatusSnapshot(html);
    expect(snap.char_loc).toBe("新 地点");
    expect(snap.char_status).toBe("平 安");
    expect(snap.system_status).toBe("正常");
    expect(snap.user_inventory).toBe("<li>长剑</li>");
  });

  it("简单字段 VALUE 可含内层标签（标签配对，不截断）", () => {
    const html = [
      '<li><strong>地点:</strong> <span>圣魂村 <b>祠堂</b> <span class="x">内</span></span></li>',
      '<li><strong>当前状态:</strong> <span><em>良好</em>  <i>稳定</i></span></li>',
    ].join("\n");
    const snap = extractStatusSnapshot(html);
    expect(snap.char_loc).toBe("圣魂村 <b>祠堂</b> <span class=\"x\">内</span>");
    expect(snap.char_status).toBe("<em>良好</em> <i>稳定</i>");
  });

  it("同名标签取第一组（mes_example 第一组示例状态即初始状态）", () => {
    const second = STATUS_HTML.replace(LOC, "第二组地点").replace("保底升级", "第二组词条");
    const snap = extractStatusSnapshot(`${STATUS_HTML}\n${second}`);
    expect(snap.char_loc).toBe(LOC);
    expect(snap.user_traits).toContain("保底升级");
    expect(snap.user_traits).not.toContain("第二组词条");
  });

  it("纯占位符模板不算真实值；匹配不到 / 畸形 HTML 返回 {} 且不抛异常", () => {
    expect(extractStatusSnapshot(GREETING_TEMPLATE)).toEqual({});
    expect(extractStatusSnapshot("这里没有状态栏")).toEqual({});
    expect(extractStatusSnapshot("")).toEqual({});
    expect(() => extractStatusSnapshot("<div id='stci_others_content'><div>未闭合")).not.toThrow();
    expect(() => extractStatusSnapshot("<<<>>>{{char_loc}}")).not.toThrow();
  });
});

describe("mergeStatusSnapshots", () => {
  it("后者覆盖前者，忽略 null/undefined/空白", () => {
    const merged = mergeStatusSnapshots(
      { char_loc: "旧地点", char_status: "旧状态", user_traits: "<li>旧词条</li>" },
      null,
      undefined,
      { char_loc: "新地点", char_status: "   ", user_traits: "" },
    );
    expect(merged).toEqual({
      char_loc: "新地点",
      char_status: "旧状态",
      user_traits: "<li>旧词条</li>",
    });
  });

  it("全空返回 {}，且不修改输入对象", () => {
    expect(mergeStatusSnapshots(null, undefined, {})).toEqual({});
    const a = { char_loc: "A" };
    const out = mergeStatusSnapshots(a, { char_loc: "B" });
    expect(a.char_loc).toBe("A");
    expect(out.char_loc).toBe("B");
  });
});

describe("fillStatusPlaceholders", () => {
  it("六个已知占位符按快照填充，未知宏原样保留", () => {
    const snap = extractStatusSnapshot(STATUS_HTML);
    const filled = fillStatusPlaceholders(GREETING_TEMPLATE, snap);
    expect(filled).toContain(LOC);
    expect(filled).toContain(CHAR_STATUS);
    expect(filled).toContain(SYSTEM_STATUS);
    expect(filled).toContain("[被动] 保底升级");
    expect(filled).toContain("神赐魂环");
    expect(filled).toContain("老杰克");
    expect(filled).not.toMatch(/\{\{(char_loc|char_status|system_status|user_traits|user_inventory|other_characters_status)\}\}/);
    expect(filled).toContain("{{user}}");
    expect(fillStatusPlaceholders("{{unknown_macro}} {{char_loc}}", snap)).toBe(
      `{{unknown_macro}} ${LOC}`,
    );
  });

  it("缺失 / 空白字段走 STATUS_FALLBACKS", () => {
    expect(STATUS_FALLBACKS).toEqual({
      char_loc: "未知",
      char_status: "暂无记录",
      system_status: "暂无记录",
      user_traits: "<li>暂无词条</li>",
      user_inventory: "<li>暂无物品</li>",
      other_characters_status: "暂无其他人物",
    });
    const filled = fillStatusPlaceholders(
      "{{char_loc}}|{{char_status}}|{{system_status}}|{{user_traits}}|{{user_inventory}}|{{other_characters_status}}",
      { char_loc: "  ", char_status: "有记录" },
    );
    expect(filled).toBe(
      "未知|有记录|暂无记录|<li>暂无词条</li>|<li>暂无物品</li>|暂无其他人物",
    );
    expect(fillStatusPlaceholders("{{char_loc}}")).toBe("未知");
  });

  it("值里的 $& / $1 / $$ 等特殊替换串按字面量安全写入", () => {
    const special = "$& $1 $$ $` $'";
    const out = fillStatusPlaceholders("A={{char_loc}} B={{char_status}}", {
      char_loc: special,
      char_status: "ok",
    });
    expect(out).toBe(`A=${special} B=ok`);
    expect(fillStatusPlaceholders("{{char_loc}}", { char_loc: "$&" })).toBe("$&");
  });

  it("STATUS_PLACEHOLDER_KEYS 是六个只读 key，hasStatusData 判断有无真实值", () => {
    expect([...STATUS_PLACEHOLDER_KEYS]).toEqual([
      "char_loc",
      "char_status",
      "system_status",
      "user_traits",
      "user_inventory",
      "other_characters_status",
    ]);
    expect(hasStatusData(null)).toBe(false);
    expect(hasStatusData({})).toBe(false);
    expect(hasStatusData({ char_loc: "   " })).toBe(false);
    expect(hasStatusData({ char_loc: "圣魂村" })).toBe(true);
  });
});

describe("真实 first_mes 模板经填充后不再含状态占位符", () => {
  it("first_mes 模板 + mes_example 快照 → 无 {{...}} 残留", () => {
    const snapshot = extractStatusSnapshot(STATUS_HTML);
    const filled = fillStatusPlaceholders(GREETING_TEMPLATE, snapshot);
    expect(filled).toContain(LOC);
    expect(filled).not.toMatch(/\{\{(char_loc|char_status|system_status|user_traits|user_inventory|other_characters_status)\}\}/);
    expect(filled).not.toContain("{{char_loc}}");
    // 填状态不负责卡宏：{{user}} 留给 expandReplyMacros 处理
    expect(filled).toContain("{{user}}'s Status");
  });
});

describe("extractStatusSnapshot · fallback 填充不算真实状态", () => {
  it("整条状态栏被 fallback 填满时提取为 {}（alternate 开场白不会被回灌）", () => {
    const filled = fillStatusPlaceholders(GREETING_TEMPLATE);
    expect(filled).toContain("未知");
    expect(filled).toContain("<li>暂无词条</li>");
    expect(extractStatusSnapshot(filled)).toEqual({});
  });

  it("混合状态栏只保留真实字段，fallback 字段被忽略", () => {
    const filled = fillStatusPlaceholders(GREETING_TEMPLATE, {
      char_loc: "星斗大森林",
      user_inventory: "<li>玄铁重剑</li>",
    });
    const snap = extractStatusSnapshot(filled);
    expect(snap).toEqual({
      char_loc: "星斗大森林",
      user_inventory: "<li>玄铁重剑</li>",
    });
    expect(Object.keys(snap).sort()).toEqual(["char_loc", "user_inventory"]);
  });

  it("isStatusFallbackValue：简单字段压缩空白后比较，列表/其他按 trim 后比较", () => {
    expect(isStatusFallbackValue("char_loc", "未知")).toBe(true);
    expect(isStatusFallbackValue("char_loc", "  未知 \n")).toBe(true);
    expect(isStatusFallbackValue("char_status", " 暂无记录 ")).toBe(true);
    expect(isStatusFallbackValue("system_status", "暂无记录")).toBe(true);
    expect(isStatusFallbackValue("user_traits", " <li>暂无词条</li> \n")).toBe(true);
    expect(isStatusFallbackValue("user_inventory", "<li>暂无物品</li>")).toBe(true);
    expect(isStatusFallbackValue("other_characters_status", " 暂无其他人物 ")).toBe(true);
    expect(isStatusFallbackValue("char_loc", "圣魂村")).toBe(false);
    expect(isStatusFallbackValue("user_traits", "<li>暂无词条</li><li>保底升级</li>")).toBe(false);
    expect(isStatusFallbackValue("char_loc", null)).toBe(false);
    expect(isStatusFallbackValue("char_loc", undefined)).toBe(false);
  });

  it("状态栏内带空白的 fallback 值同样被忽略，真实值仍可提取", () => {
    const html = [
      "<li><strong>地点:</strong> <span>\n  未知 \n</span></li>",
      "<li><strong>当前状态:</strong> <span>\n 完好 \n</span></li>",
      "<li><strong>系统状态:</strong> <span> 暂无记录 </span></li>",
      "<li><strong>持有词条:</strong><ul><li>暂无词条</li></ul></li>",
      '<div id="stci_others_content"> 暂无其他人物 </div>',
    ].join("\n");
    expect(extractStatusSnapshot(html)).toEqual({ char_status: "完好" });
  });
});
