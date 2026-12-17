"use client";

import { RotateCcw } from "lucide-react";
import { useDesktop } from "../context";
import { Btn, Kicker, cx } from "../ui";
import { DEFAULT_FONT_PCT, FONT_PRESETS } from "./shared";

export default function AppearanceCard() {
  const { uiScale, setUiScale, toast } = useDesktop();
  const pct = Math.round(uiScale * 100);
  const fill = Math.max(0, Math.min(100, ((pct - 100) / 40) * 100));

  function choose(nextPct: number) {
    setUiScale(nextPct / 100);
  }

  function reset() {
    setUiScale(DEFAULT_FONT_PCT / 100);
    toast("界面字号已恢复 118%。", "gold");
  }

  return (
    <section className="ngd-panel ngd-panel-gold ngd-set-card ngd-set-appear" aria-labelledby="ngd-set-appear-title">
      <header className="ngd-set-cardhead">
        <div>
          <Kicker text="READABILITY" />
          <h2 id="ngd-set-appear-title" className="ngd-set-cardtitle">界面字号</h2>
        </div>
        <div className="ngd-set-shortcuts" aria-label="快捷键提示">
          <span><kbd className="ngd-set-kbd">⌘ =</kbd> 放大</span>
          <span><kbd className="ngd-set-kbd">⌘ −</kbd> 缩小</span>
          <span><kbd className="ngd-set-kbd">⌘ 0</kbd> 重置</span>
        </div>
      </header>
      <div className="ngd-set-appeargrid">
        <div className="ngd-set-appearcontrols">
          <div className="ngd-set-scalehead">
            <span className="ngd-set-scalehint">拖动滑杆或点选预设，所有页面立即生效</span>
            <span className="ngd-set-scaleval" aria-live="polite">{pct}<small>%</small></span>
          </div>
          <div className="ngd-set-scalerow">
            <span className="ngd-set-aa is-small" aria-hidden>A</span>
            <input
              className="ngd-set-range"
              type="range"
              min={100}
              max={140}
              step={1}
              value={pct}
              aria-label="界面字号百分比"
              onChange={(e) => choose(Number(e.target.value))}
              style={{ ["--fill" as string]: `${fill}%` }}
            />
            <span className="ngd-set-aa is-large" aria-hidden>A</span>
          </div>
          <div className="ngd-set-ticks" aria-hidden>
            <span>100%</span>
            <span>140%</span>
          </div>
          <div className="ngd-set-presets" role="group" aria-label="字号预设">
            {FONT_PRESETS.map((p) => {
              const on = pct === p.pct;
              return (
                <button
                  key={p.pct}
                  type="button"
                  className={cx("ngd-set-preset", on && "is-on")}
                  aria-pressed={on}
                  onClick={() => choose(p.pct)}
                >
                  <span>{p.label}</span>
                  <em>{p.pct}</em>
                </button>
              );
            })}
            <span className="ngd-set-presetspacer" />
            <Btn
              tone="ghost"
              size="xs"
              icon={<RotateCcw size={11} strokeWidth={1.9} />}
              onClick={reset}
              disabled={pct === DEFAULT_FONT_PCT}
              title="恢复标准 118%"
            >
              重置
            </Btn>
          </div>
          <p className="ngd-set-note">
            只影响界面文字，不会改变聊天内容。也可以随时用 <kbd className="ngd-set-kbd">⌘ =</kbd> 放大、
            <kbd className="ngd-set-kbd">⌘ −</kbd> 缩小、<kbd className="ngd-set-kbd">⌘ 0</kbd> 回到标准。
          </p>
        </div>
        <div className="ngd-set-preview" aria-label="字号预览">
          <span className="ngd-set-preview-kicker">PREVIEW · 夜航预览</span>
          <p className="ngd-set-preview-title">夜深了，旅行者</p>
          <p className="ngd-set-preview-body">
            把想做的事说出口，会长会替你把它锻造成第一份委托。这是一行正文预览。
          </p>
          <p className="ngd-set-preview-meta">THE SALON · 12 月 16 日 · 会长在灯下</p>
        </div>
      </div>
    </section>
  );
}
