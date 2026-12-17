"use client";

import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import "./GateScreen.css";
import { BrandMark, Kicker } from "./ui";

export default function GateScreen({ onPassed }: { onPassed: () => void }) {
  const [pushing, setPushing] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setMounted(true), 80);
    return () => window.clearTimeout(t);
  }, []);

  function pushDoor() {
    if (pushing) return;
    setPushing(true);
    window.setTimeout(onPassed, 760);
  }

  return (
    <main className={`ngd-gate ${mounted ? "is-in" : ""} ${pushing ? "is-pushing" : ""}`}>
      <header className="ngd-gate-top">
        <div className="ngd-gate-brand">
          <BrandMark size={34} />
          <div>
            <div className="ngd-brand-name">二周目协会</div>
            <div className="ngd-brand-sub"><i /> NG+ GUILD</div>
          </div>
        </div>
        <div className="ngd-gate-scene">第一幕 · 推门</div>
      </header>

      <div className="ngd-gate-center">
        <span className="ngd-gate-pill"><i /> NG+ · 二周目协会</span>
        <h1 className="ngd-gate-title">叮 —— 您已解锁「二周目」</h1>
        <p className="ngd-gate-sub">这间协会，专为重新开始的人生服务。</p>

        <div className="ngd-door-wrap" aria-hidden>
          <div className="ngd-door-glow" />
          <div className="ngd-door-arch">
            <span className="ngd-door-pendant" />
            <div className="ngd-door-panel" />
            <div className="ngd-door-window"><i /></div>
            <div className="ngd-door-plate"><span>二周目协会</span><small>NG+ GUILD</small></div>
            <span className="ngd-door-handle" />
            <span className="ngd-door-gap" />
          </div>
        </div>

        <button type="button" className="ngd-gate-btn" onClick={pushDoor} disabled={pushing}>
          <span>{pushing ? "门开了……" : "推开它"}</span>
          {pushing ? null : <ArrowRight size={16} strokeWidth={1.9} />}
        </button>
        <p className="ngd-gate-note">不用注册，也不用填任何东西</p>
      </div>

      <footer className="ngd-gate-foot">
        <Kicker text="A SECOND LIFE, A NEW LEDGER" tint="var(--n-gold)" />
        <span>为想重新开始的人，留一盏灯。</span>
      </footer>
    </main>
  );
}
