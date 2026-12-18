import { describe, it, expect } from "vitest";
import { parseImageRequestEdits, type ImageRequestParseContext } from "../../src/server/image/request";

const base: ImageRequestParseContext = {
  allowVeniceEdit: false,
  hasReference: false,
  rpEnabled: true,
  defaultWidth: 832,
  defaultHeight: 1216,
};

describe("API 请求预览确认参数校验", () => {
  it("Venice 文生图：保留编辑后的 prompt / 模型 / 宽高 / 负面词 / safeMode", () => {
    const r = parseImageRequestEdits({
      backend: "venice", prompt: "  a window scene  ", model: "wai-Illustrious",
      width: 832, height: 1216, negativePrompt: " text, watermark ", safeMode: false,
    }, base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toMatchObject({
      backend: "venice", prompt: "a window scene", model: "wai-Illustrious",
      width: 832, height: 1216, negativePrompt: "text, watermark", safeMode: false,
    });
  });

  it("R18 关闭时强制 safe_mode=true（即使客户端传 false）", () => {
    const r = parseImageRequestEdits({ backend: "venice", prompt: "x", model: "lustify-v8", safeMode: false }, { ...base, rpEnabled: false });
    expect(r.ok && r.value.safeMode).toBe(true);
    const r2 = parseImageRequestEdits({ backend: "venice", prompt: "x", model: "lustify-v8", safeMode: true }, base);
    expect(r2.ok && r2.value.safeMode).toBe(true);
  });

  it("WAI 宽高必须是 16 的倍数；非法宽高拒绝", () => {
    const r = parseImageRequestEdits({ backend: "venice", prompt: "x", model: "wai-Illustrious", width: 833, height: 1216 }, base);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/16 的倍数/);
    const r2 = parseImageRequestEdits({ backend: "venice", prompt: "x", model: "wai-Illustrious", width: 100, height: 1216 }, base);
    expect(r2.ok).toBe(false);
  });

  it("参考图编辑仅允许暗面 + 有参考图时使用；否则拒绝", () => {
    const raw = { backend: "venice", prompt: "edit this", model: "qwen-edit-uncensored", aspectRatio: "3:4", safeMode: false, sourceMessageId: "m1" };
    const no = parseImageRequestEdits(raw, base);
    expect(no.ok).toBe(false);
    if (!no.ok) expect(no.error).toMatch(/只能用于暗面/);
    const noRef = parseImageRequestEdits(raw, { ...base, allowVeniceEdit: true, hasReference: false });
    expect(noRef.ok).toBe(false);
    if (!noRef.ok) expect(noRef.error).toMatch(/参考图/);
    const yes = parseImageRequestEdits(raw, { ...base, allowVeniceEdit: true, hasReference: true });
    expect(yes.ok).toBe(true);
    if (yes.ok) expect(yes.value).toMatchObject({
      backend: "venice", model: "qwen-edit-uncensored", aspectRatio: "3:4", safeMode: false, sourceMessageId: "m1",
    });
  });

  it("Venice prompt 上限：WAI 1500、Qwen Image 3 可到 10000", () => {
    const waiLong = parseImageRequestEdits({ backend: "venice", prompt: "x".repeat(1501), model: "wai-Illustrious" }, base);
    expect(waiLong.ok).toBe(false);
    if (!waiLong.ok) expect(waiLong.error).toMatch(/最多 1500/);
    const qwenLong = parseImageRequestEdits({ backend: "venice", prompt: "x".repeat(1501), model: "qwen-image-3" }, base);
    expect(qwenLong.ok).toBe(true);
  });

  it("自定义 API 需要模型名；保留模型 / 宽高", () => {
    expect(parseImageRequestEdits({ backend: "api", prompt: "x", model: "" }, base).ok).toBe(false);
    const r = parseImageRequestEdits({ backend: "api", prompt: "x", model: "my-model", width: 1024, height: 1024 }, base);
    expect(r.ok && r.value).toMatchObject({ backend: "api", model: "my-model", width: 1024, height: 1024 });
  });

  it("改用本地生成：忽略模型 / safeMode，保留 prompt 宽高与 sourceMessageId", () => {
    const r = parseImageRequestEdits({
      backend: "mflux", prompt: " local prompt ", model: "qwen-edit-uncensored", width: 832, height: 1216, safeMode: false, sourceMessageId: "dark-1",
    }, base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual({ backend: "mflux", prompt: "local prompt", width: 832, height: 1216, sourceMessageId: "dark-1" });
  });

  it("空 prompt / 未知 backend / 缺对象 / 宽高超限都拒绝", () => {
    expect(parseImageRequestEdits(null, base).ok).toBe(false);
    expect(parseImageRequestEdits({ backend: "venice", prompt: "   ", model: "wai-Illustrious" }, base).ok).toBe(false);
    expect(parseImageRequestEdits({ backend: "nope", prompt: "x" }, base).ok).toBe(false);
    expect(parseImageRequestEdits({ backend: "mflux", prompt: "x", width: 2000, height: 1216 }, base).ok).toBe(false);
  });
});
