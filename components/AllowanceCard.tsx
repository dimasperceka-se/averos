"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { FREE_QUOTA_HA } from "@/lib/quota";

type Plan = { title: string; usedHa: number; quotaHa: number; caption: string; cta: string };

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** Current allowance: an active subscription's monthly quota, otherwise the free hectares. */
function usePlan(): Plan | null {
  const [plan, setPlan] = useState<Plan | null>(null);
  useEffect(() => {
    let live = true;
    const get = (url: string) => fetch(url, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([get("/api/paypal/checkout"), get("/api/usage")]).then(([billing, usage]) => {
      if (!live) return;
      type Sub = { plan: "regular" | "pro"; active: boolean; remainingHa: number };
      const sub = (billing?.subscriptions as Sub[] | undefined)?.find((s) => s.active);
      if (sub) {
        const quotaHa = sub.plan === "pro" ? 500 : 100;
        const usedHa = Math.max(0, quotaHa - sub.remainingHa);
        setPlan({
          title: sub.plan === "pro" ? "Professional plan" : "Regular plan",
          usedHa,
          quotaHa,
          caption: `${fmt(usedHa)} of ${quotaHa} ha used this month`,
          cta: sub.plan === "pro" ? "Manage billing →" : "Upgrade plan →",
        });
      } else {
        const usedHa = Math.min(FREE_QUOTA_HA, usage?.freeUsedHa ?? 0);
        setPlan({
          title: billing?.paid ? "Pay as you go" : "Free allowance",
          usedHa,
          quotaHa: FREE_QUOTA_HA,
          caption: `${fmt(usedHa)} of ${FREE_QUOTA_HA} free ha used`,
          cta: "Choose a plan →",
        });
      }
    });
    return () => {
      live = false;
    };
  }, []);
  return plan;
}

/** Hectares left on the free allowance or the plan, for the dashboard sidebar. */
export default function AllowanceCard() {
  const plan = usePlan();
  const month = new Date().toLocaleString("en", { month: "short" });
  return (
    <section aria-label="Allowance" className="flex flex-col gap-2.5 rounded-xl bg-white/10 p-3.5">
      {plan ? (
        <>
          <div className="flex justify-between text-[13px]">
            <span className="font-semibold text-white">{plan.title}</span>
            <span className="text-slate-300">{month}</span>
          </div>
          <div
            role="progressbar"
            aria-label={plan.caption}
            aria-valuemin={0}
            aria-valuemax={plan.quotaHa}
            aria-valuenow={plan.usedHa}
            className="h-1.5 overflow-hidden rounded-full bg-white/15"
          >
            <div className="h-full bg-accent" style={{ width: `${Math.min(100, (plan.usedHa / plan.quotaHa) * 100)}%` }} />
          </div>
          <span className="text-[13px] text-slate-200">{plan.caption}</span>
          <Link href="/checkout" className="text-[13px] font-semibold text-accent no-underline hover:underline">
            {plan.cta}
          </Link>
        </>
      ) : (
        <span className="text-[13px] text-slate-300">Loading plan…</span>
      )}
    </section>
  );
}
