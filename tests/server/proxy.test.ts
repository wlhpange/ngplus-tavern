import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const requireCjs = createRequire(import.meta.url);
const proxy = requireCjs("../../electron/proxy.cjs") as {
  parseScutilProxy: (text: string) => string;
  resolveBackendProxyEnv: (opts?: {
    env?: Record<string, string | undefined>;
    envFile?: Record<string, string | undefined>;
    scutilText?: string;
  }) => { env: Record<string, string>; source: string; label: string };
};

const SAMPLE = `<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  ProxyAutoConfigEnable : 0
  SOCKSEnable : 1
  SOCKSPort : 7897
  SOCKSProxy : 127.0.0.1
}`;

describe("macOS 系统代理解析（electron/proxy.cjs）", () => {
  it("从 scutil --proxy 样例读出 http://127.0.0.1:7897", () => {
    expect(proxy.parseScutilProxy(SAMPLE)).toBe("http://127.0.0.1:7897");
  });

  it("只有 HTTP 启用时也可用；全关则返回空", () => {
    const httpOnly = "  HTTPEnable : 1\n  HTTPProxy : 10.0.0.2\n  HTTPPort : 8080\n  HTTPSEnable : 0\n";
    expect(proxy.parseScutilProxy(httpOnly)).toBe("http://10.0.0.2:8080");
    expect(proxy.parseScutilProxy("  HTTPEnable : 0\n  HTTPSEnable : 0\n")).toBe("");
  });

  it("没有代理 env 时回退系统代理，并注入 NODE_USE_ENV_PROXY / NO_PROXY", () => {
    const r = proxy.resolveBackendProxyEnv({ env: {}, envFile: {}, scutilText: SAMPLE });
    expect(r.source).toBe("system");
    expect(r.label).toBe("127.0.0.1:7897");
    expect(r.env).toMatchObject({
      NODE_USE_ENV_PROXY: "1",
      HTTPS_PROXY: "http://127.0.0.1:7897",
      HTTP_PROXY: "http://127.0.0.1:7897",
      https_proxy: "http://127.0.0.1:7897",
      http_proxy: "http://127.0.0.1:7897",
    });
    expect(r.env.NO_PROXY).toContain("127.0.0.1");
    expect(r.env.NO_PROXY).toContain("localhost");
  });

  it("已有 HTTPS_PROXY 时优先用环境变量（不读系统）", () => {
    const r = proxy.resolveBackendProxyEnv({ env: { HTTPS_PROXY: "http://127.0.0.1:9999" }, envFile: {}, scutilText: SAMPLE });
    expect(r.source).toBe("environment");
    expect(r.env.HTTPS_PROXY).toBe("http://127.0.0.1:9999");
  });

  it("NGPLUS_PROXY 可显式覆盖系统代理；off 可强制直连", () => {
    const r = proxy.resolveBackendProxyEnv({ env: { NGPLUS_PROXY: "127.0.0.1:8888" }, envFile: {}, scutilText: SAMPLE });
    expect(r.source).toBe("NGPLUS_PROXY");
    expect(r.env.HTTPS_PROXY).toBe("http://127.0.0.1:8888");
    const off = proxy.resolveBackendProxyEnv({ env: {}, envFile: { NGPLUS_PROXY: "off" }, scutilText: SAMPLE });
    expect(off.env).toEqual({});
    expect(off.source).toBe("disabled");
  });

  it("无任何代理源时返回空对象（保持直连）", () => {
    const r = proxy.resolveBackendProxyEnv({ env: {}, envFile: {}, scutilText: "  HTTPEnable : 0\n  HTTPSEnable : 0\n" });
    expect(r.env).toEqual({});
    expect(r.source).toBe("");
  });
});
