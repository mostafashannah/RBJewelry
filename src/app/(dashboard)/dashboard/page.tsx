"use client";
import { RadwaAssistant } from "@/components/radwa-assistant";
import { useState, useEffect } from "react";
import { TrendingDown, Package, ShoppingBag, Users, Bell, BellOff } from "lucide-react";
import Link from "next/link";

interface Summary {
  revenue: number;
  grossRevenue: number;
  shippingCost: number;
  totalExpenses: number;
  profit: number;
  balance: number;
  stockValue: number;
  stockItemCount: number;
  paidOrderCount: number;
  totalInvested: number;
  investmentCount: number;
  byCategory: Record<string, number>;
}

export default function DashboardPage() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [notifStatus, setNotifStatus] = useState<"default" | "granted" | "denied">("default");

  useEffect(() => {
    if ("Notification" in window) setNotifStatus(Notification.permission as "default" | "granted" | "denied");
  }, []);

  const enableNotifications = async () => {
    if (!("Notification" in window) || !("serviceWorker" in navigator)) return;
    const perm = await Notification.requestPermission();
    setNotifStatus(perm as "default" | "granted" | "denied");
    if (perm === "granted") {
      const reg = await navigator.serviceWorker.register("/sw.js");
      const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!pub) return;
      const existing = await reg.pushManager.getSubscription();
      const sub = existing ?? await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: pub,
      });
      await fetch("/api/push/subscribe", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub),
      });
    }
  };

  useEffect(() => {
    fetch("/api/finances/summary")
      .then((r) => r.json())
      .then((data) => {
        if (data && !data.error) setSummary({
          revenue: data.revenue ?? 0,
          grossRevenue: data.grossRevenue ?? 0,
          shippingCost: data.shippingCost ?? 0,
          totalExpenses: data.totalExpenses ?? 0,
          profit: data.profit ?? 0,
          balance: data.balance ?? 0,
          stockValue: data.stockValue ?? 0,
          stockItemCount: data.stockItemCount ?? 0,
          paidOrderCount: data.paidOrderCount ?? 0,
          totalInvested: data.totalInvested ?? 0,
          investmentCount: data.investmentCount ?? 0,
          byCategory: data.byCategory ?? {},
        });
      })
      .catch(() => null);
  }, []);


  return (
    <div className="p-4 md:p-8 space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900">Overview</h1>
          <p className="text-sm text-zinc-500 mt-1">RB Jewelry dashboard</p>
        </div>
        {notifStatus !== "granted" && (
          <button onClick={enableNotifications}
            className={`flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl border transition-colors shrink-0 ${
              notifStatus === "denied"
                ? "border-red-200 text-red-400 bg-red-50"
                : "border-amber-200 text-amber-600 bg-amber-50 hover:bg-amber-100"
            }`}>
            {notifStatus === "denied" ? <BellOff size={13} /> : <Bell size={13} />}
            {notifStatus === "denied" ? "Notifications blocked" : "Enable Notifications"}
          </button>
        )}
        {notifStatus === "granted" && (
          <span className="flex items-center gap-1.5 text-xs text-emerald-600 bg-emerald-50 px-3 py-2 rounded-xl border border-emerald-200 shrink-0">
            <Bell size={13} /> Notifications on
          </span>
        )}
      </div>

      {/* Financial P&L */}
      {summary && (
        <div className="space-y-3">
          <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide">Financials</p>
          {/* Actual Profit */}
          {(() => {
            const actualProfit = (summary.revenue ?? 0) + (summary.stockValue ?? 0) - (summary.totalExpenses ?? 0);
            return (
              <div className={`rounded-xl p-4 border ${actualProfit >= 0 ? "bg-emerald-50 border-emerald-200" : "bg-red-50 border-red-200"}`}>
                <p className="text-xs text-zinc-500 mb-1">Actual Profit = Net Revenue + Stock Value − Expenses</p>
                <p className={`text-3xl font-bold ${actualProfit >= 0 ? "text-emerald-600" : "text-red-500"}`}>
                  {actualProfit >= 0 ? "+" : ""}{actualProfit.toLocaleString()} EGP
                </p>
                <div className="flex gap-4 mt-2 text-[11px] text-zinc-400">
                  <span>Revenue {(summary.revenue ?? 0).toLocaleString()}</span>
                  <span>+ Stock {(summary.stockValue ?? 0).toLocaleString()}</span>
                  <span>− Exp {(summary.totalExpenses ?? 0).toLocaleString()}</span>
                </div>
              </div>
            );
          })()}

          {/* Balance */}
          {(() => {
            const bal = summary.balance ?? 0;
            return (
              <div className={`rounded-xl p-4 border ${bal >= 0 ? "bg-emerald-50 border-emerald-200" : "bg-red-50 border-red-200"}`}>
                <p className="text-xs text-zinc-500 mb-1">Balance = Invested + Net Revenue − Expenses</p>
                <p className={`text-3xl font-bold ${bal >= 0 ? "text-emerald-600" : "text-red-500"}`}>
                  {bal >= 0 ? "+" : ""}{bal.toLocaleString()} EGP
                </p>
              </div>
            );
          })()}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-zinc-100 rounded-xl p-4">
              <div className="flex items-center gap-1.5 mb-2">
                <ShoppingBag size={13} className="text-emerald-500" />
                <p className="text-xs text-zinc-400">Net Revenue</p>
              </div>
              <p className="text-xl font-semibold text-emerald-600">{(summary.revenue ?? 0).toLocaleString()}</p>
              <p className="text-[10px] text-zinc-400 mt-0.5">{summary.paidOrderCount ?? 0} orders · -{(summary.shippingCost ?? 0).toLocaleString()} ship</p>
            </div>
            <div className="bg-white border border-zinc-100 rounded-xl p-4">
              <div className="flex items-center gap-1.5 mb-2">
                <TrendingDown size={13} className="text-red-400" />
                <p className="text-xs text-zinc-400">Expenses</p>
              </div>
              <p className="text-xl font-semibold text-red-500">{(summary.totalExpenses ?? 0).toLocaleString()}</p>
              <p className="text-[10px] text-zinc-400 mt-0.5">EGP total</p>
            </div>
            <div className="bg-white border border-zinc-100 rounded-xl p-4">
              <div className="flex items-center gap-1.5 mb-2">
                <Users size={13} className="text-purple-500" />
                <p className="text-xs text-zinc-400">Invested</p>
              </div>
              <p className="text-xl font-semibold text-purple-600">{(summary.totalInvested ?? 0).toLocaleString()}</p>
              <p className="text-[10px] text-zinc-400 mt-0.5">EGP by shareholders</p>
            </div>
            <div className="bg-white border border-zinc-100 rounded-xl p-4">
              <div className="flex items-center gap-1.5 mb-2">
                <Package size={13} className="text-amber-500" />
                <p className="text-xs text-zinc-400">Stock Value</p>
              </div>
              <p className="text-xl font-semibold text-amber-600">{(summary.stockValue ?? 0).toLocaleString()}</p>
              <p className="text-[10px] text-zinc-400 mt-0.5">{summary.stockItemCount ?? 0} items · EGP cost</p>
            </div>
          </div>
        </div>
      )}

      {/* Quick links */}
      <div className="grid grid-cols-2 gap-3">
        {[
          { href: "/inbox", label: "Open Inbox", sub: "View messages" },
          { href: "/inventory", label: "Inventory", sub: "Manage stock" },
          { href: "/orders", label: "Sync Orders", sub: "Update from Shopify" },
          { href: "/finances", label: "Finances", sub: "P&L & expenses" },
        ].map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="bg-white border border-zinc-100 rounded-xl p-4 hover:bg-zinc-50 transition-colors"
          >
            <p className="text-sm font-medium text-zinc-900">{item.label}</p>
            <p className="text-xs text-zinc-400 mt-0.5">{item.sub}</p>
          </Link>
        ))}
      </div>
      {/* Radwa — AI assistant, docked at the bottom of the screen */}
      <RadwaAssistant />
    </div>
  );
}
