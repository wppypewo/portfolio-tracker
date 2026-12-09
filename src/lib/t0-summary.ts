import type { DashboardData } from "@/components/dashboard/types";
import type { AccountRow } from "@/lib/dashboard-data";
import { shiftDate } from "@/lib/dca-precheck";

type Extras = {
  generatedAt: string;
  accounts: (Pick<AccountRow, "id" | "last_priced_at"> & { updated_at: string | null })[];
};

export function buildT0Summary(dashboard: DashboardData, extras: Extras) {
  const { summary, today } = dashboard;
  const start = shiftDate(today, -89);
  const accounts = new Map(extras.accounts.map((row) => [row.id, row]));
  const notes = new Set([
    "單位：xirr、twr、max_drawdown 是比率（0.1 = 10%，回撤為負值）；unrealized.pct、weight_pct、unrealized_pct 已是百分比（10 = 10%）。",
    "income_total 為歷來股息與利息合計。",
    "holdings 的 weight_pct 與 unrealized_pct 沿用首頁持倉帳本的市值、淨值與成本換算。",
    "price_date 取自帳戶 last_priced_at；price_refresh 沿用扣款核對表的 updated_at，其他帳戶異動也可能更新此時間。",
  ]);
  const stamps: string[] = [];
  const holdings = dashboard.holdings.filter((h) => h.status !== "archived").map((h) => {
    const row = accounts.get(h.id);
    if (h.market !== "manual" && h.symbol !== null && row?.updated_at) {
      stamps.push(row.updated_at);
    }
    if (!row?.last_priced_at) notes.add("部分持倉缺少報價日期。");
    if (h.cost <= 0) notes.add("部分持倉成本非正，無法計算 unrealized_pct。");
    if (summary.total <= 0) notes.add("淨值非正，無法計算持倉權重。");
    return {
      name: h.name,
      symbol: h.symbol,
      asset_class: h.cls,
      value: h.value,
      weight_pct: summary.total > 0 ? (h.value / summary.total) * 100 : null,
      unrealized_pct: h.cost > 0 ? ((h.value - h.cost) / h.cost) * 100 : null,
      price_date: row?.last_priced_at ?? null,
    };
  });
  stamps.sort((a, b) => Date.parse(a) - Date.parse(b));
  if (!stamps.length) notes.add("沒有可用的抓價帳戶更新時間。");
  if (summary.totalCost <= 0) notes.add("總成本非正，無法計算 unrealized.pct。");
  if (!summary.xirrShowable) notes.add("XIRR 無解或現金流期間未滿首頁顯示門檻。");
  if (summary.twrCum === null) notes.add("首頁未產生累積 TWR。");
  if (summary.maxDrawdown === null) notes.add("首頁未產生最大回撤。");

  return {
    generated_at: extras.generatedAt,
    net_worth: summary.total,
    cost_basis: summary.totalCost,
    unrealized: {
      amount: summary.unrealized,
      pct: summary.totalCost > 0 ? summary.unrealizedPct : null,
    },
    realized: summary.totalRealized,
    income_total: summary.dividendAll + summary.interestAll,
    xirr: summary.xirrShowable ? summary.xirr : null,
    twr: summary.twrCum,
    max_drawdown: summary.maxDrawdown,
    trend: dashboard.series.filter(({ date }) => date >= start && date <= today),
    holdings,
    accounts_count: summary.accounts,
    price_refresh: { oldest: stamps[0] ?? null, newest: stamps.at(-1) ?? null },
    notes: [...notes],
  };
}
