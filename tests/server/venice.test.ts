import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  VENICE_MODELS,
  VENICE_EDIT_MODEL_ID,
  buildVeniceGeneratePayload,
  buildVeniceEditPayload,
  describeVeniceError,
  generateVeniceImage,
  getVeniceModel,
  snapVeniceSize,
  veniceGenerateModel,
} from "../../src/server/image/venice";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Venice 模型表", () => {
  it("包含二次元 / 写实 / 高画质 / 无审查参考编辑，并带价格", () => {
    const ids = VENICE_MODELS.map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(["wai-Illustrious", "lustify-v8", "qwen-image-3", "qwen-edit-uncensored"]));
    expect(getVeniceModel("wai-Illustrious")?.priceUsd).toBe(0.01);
    expect(getVeniceModel("lustify-v8")?.priceUsd).toBe(0.01);
    expect(getVeniceModel("qwen-image-3")?.priceUsd).toBe(0.04);
    expect(getVeniceModel(VENICE_EDIT_MODEL_ID)?.kind).toBe("edit");
    expect(getVeniceModel(VENICE_EDIT_MODEL_ID)?.priceUsd).toBe(0.04);
  });

  it("无效 / 非文生图模型回落到默认 WAI", () => {
    expect(veniceGenerateModel("nope").id).toBe("wai-Illustrious");
    expect(veniceGenerateModel("qwen-edit-uncensored").id).toBe("wai-Illustrious");
    expect(veniceGenerateModel("qwen-image-3").id).toBe("qwen-image-3");
  });
});

describe("Venice payload", () => {
  it("WAI 宽高按 16 对齐；safe_mode=false 才不模糊；negative_prompt 非空才带", () => {
    const def = getVeniceModel("wai-Illustrious")!;
    const p = buildVeniceGeneratePayload(def, "1girl", {
      width: 832, height: 1216, safeMode: false, negativePrompt: " watermark, text ",
    });
    expect(p).toEqual({
      model: "wai-Illustrious", prompt: "1girl", width: 832, height: 1216,
      safe_mode: false, format: "webp", negative_prompt: "watermark, text",
    });
    const p2 = buildVeniceGeneratePayload(def, "x", { width: 833, height: 1215, safeMode: true, negativePrompt: "   " });
    expect(p2.width).toBe(832);
    expect(p2.height).toBe(1216);
    expect(p2.safe_mode).toBe(true);
    expect("negative_prompt" in p2).toBe(false);
  });

  it("snapVeniceSize 对齐 / 限制在 256–1536", () => {
    expect(snapVeniceSize(832, 1216, 16)).toEqual({ width: 832, height: 1216 });
    expect(snapVeniceSize(100, 5000, 16)).toEqual({ width: 256, height: 1536 });
    expect(snapVeniceSize(1000, 1500, 8)).toEqual({ width: 1000, height: 1504 });
  });

  it("编辑 payload：qwen-edit-uncensored + 参考图 base64 + aspect_ratio + safe_mode", () => {
    const p = buildVeniceEditPayload("scene", "AAAA", { aspectRatio: "3:4", safeMode: false });
    expect(p).toEqual({
      model: "qwen-edit-uncensored", prompt: "scene", image: "AAAA",
      aspect_ratio: "3:4", safe_mode: false, output_format: "webp",
    });
    expect(buildVeniceEditPayload("x", "y", { aspectRatio: "bad" }).aspect_ratio).toBe("2:3");
  });
});

describe("Venice 错误分类", () => {
  it("401 / 402 / 422 / 429 都是可读中文", () => {
    expect(describeVeniceError(401, "{}").message).toMatch(/Key/);
    expect(describeVeniceError(402, JSON.stringify({ error: "Insufficient balance" })).message).toMatch(/余额不足/);
    const e422 = describeVeniceError(422, JSON.stringify({ error: "content policy", credits_refunded: true }));
    expect(e422.message).toMatch(/422/);
    expect(e422.message).toMatch(/未扣费/);
    expect(describeVeniceError(429, "").message).toMatch(/429/);
    expect(describeVeniceError(503, "").status).toBe(503);
  });
});

describe("generateVeniceImage（mock fetch）", () => {
  const cfg = { veniceApiKey: "test-key", veniceModel: "wai-Illustrious", width: 832, height: 1216 };

  it("没填 Key 直接报错，不发请求", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(generateVeniceImage({ ...cfg, veniceApiKey: "" }, { prompt: "x" })).rejects.toThrow(/API Key/);
    expect(f).not.toHaveBeenCalled();
  });

  it("文生图：POST /image/generate，体里 safe_mode:false 与尺寸正确，解析 images[0]", async () => {
    const imageBytes = Buffer.from("fake-webp-bytes");
    const f = vi.fn(async () => new Response(JSON.stringify({ images: [imageBytes.toString("base64")] }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", f);
    const out = await generateVeniceImage(cfg, {
      prompt: "a window scene", model: "wai-Illustrious", width: 832, height: 1216, safeMode: false, negativePrompt: "text",
    });
    expect(out.equals(imageBytes)).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/image\/generate$/);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: "wai-Illustrious", prompt: "a window scene", width: 832, height: 1216,
      safe_mode: false, negative_prompt: "text", format: "webp",
    });
  });

  it("编辑：POST /image/edit，image=参考文件 base64，原始字节返回", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "venice-test-"));
    const ref = path.join(dir, "avatar.webp");
    fs.writeFileSync(ref, Buffer.from("PORTRAIT-SOURCE"));
    const outBytes = Buffer.from("EDITED-IMAGE");
    const f = vi.fn(async () => new Response(new Uint8Array(outBytes), { status: 200, headers: { "content-type": "image/webp" } }));
    vi.stubGlobal("fetch", f);
    try {
      const out = await generateVeniceImage(cfg, {
        prompt: "window scene", model: "qwen-edit-uncensored", aspectRatio: "2:3", safeMode: false, referencePaths: [ref],
      });
      expect(out.equals(outBytes)).toBe(true);
      const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toMatch(/\/image\/edit$/);
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe("qwen-edit-uncensored");
      expect(body.image).toBe(Buffer.from("PORTRAIT-SOURCE").toString("base64"));
      expect(body.aspect_ratio).toBe("2:3");
      expect(body.safe_mode).toBe(false);
      expect(body.output_format).toBe("webp");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("422 内容政策 → 抛带 422 的 Venice 错误", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "content policy", credits_refunded: true }), { status: 422 })));
    await expect(generateVeniceImage(cfg, { prompt: "x", model: "wai-Illustrious" })).rejects.toThrow(/422/);
  });

  it("编辑模型缺参考图 → 不发请求并报错", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(generateVeniceImage(cfg, { prompt: "x", model: "qwen-edit-uncensored", referencePaths: [] })).rejects.toThrow(/参考图/);
    expect(f).not.toHaveBeenCalled();
  });

  it("prompt 超过模型上限先拦下", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    await expect(generateVeniceImage(cfg, { prompt: "x".repeat(1501), model: "wai-Illustrious" })).rejects.toThrow(/提示词太长/);
    expect(f).not.toHaveBeenCalled();
  });

  it("fetch 异常：错误带底层 cause code 与 NGPLUS_PROXY 代理提示，并重试一次", async () => {
    const err = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "UND_ERR_CONNECT_TIMEOUT", message: "Connect Timeout Error" },
    });
    const f = vi.fn(async () => { throw err; });
    vi.stubGlobal("fetch", f);
    let message = "";
    try {
      await generateVeniceImage(cfg, { prompt: "x", model: "wai-Illustrious" });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toMatch(/UND_ERR_CONNECT_TIMEOUT/);
    expect(message).toMatch(/NGPLUS_PROXY/);
    expect(message).toMatch(/Connect Timeout Error/);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
