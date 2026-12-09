import { describe, expect, it } from "vitest";
import { buildDashboardData } from "./dashboard-data";
import { buildDemoInputs } from "./demo-data";
import { buildT0Summary } from "./t0-summary";

const today = "2026-07-05";
const generatedAt = "2026-07-05T12:00:00.000Z";
const input = {
  ...buildDemoInputs(today),
  bench: { spy: [], qqq: [], tw0050: [], btc: [] },
  fxHistory: [],
  now: new Date(generatedAt),
};

describe("buildT0Summary", () => {
  it("輸出首頁指標、有效持倉與含當日的近 90 天曲線", () => {
    const dashboard = buildDashboardData(input);
    const { summary } = dashboard;
    const accounts = input.accounts.map((a, i) => ({
      ...a,
      updated_at: a.price_market === "manual" ? "2020-01-01T00:00:00Z" : `2026-07-0${i + 1}T11:00:00Z`,
    }));
    const refresh = accounts.filter((a) => a.price_market !== "manual" && a.symbol !== null)
      .map((a) => a.updated_at).sort();
    const result = buildT0Summary(dashboard, { generatedAt, accounts });
    expect(result).toStrictEqual({
      generated_at: generatedAt,
      net_worth: summary.total,
      cost_basis: summary.totalCost,
      unrealized: { amount: summary.unrealized, pct: summary.unrealizedPct },
      realized: summary.totalRealized,
      income_total: summary.dividendAll + summary.interestAll,
      xirr: summary.xirr,
      twr: summary.twrCum,
      max_drawdown: summary.maxDrawdown,
      trend: dashboard.series.filter((p) => p.date >= "2026-04-07" && p.date <= today),
      holdings: dashboard.holdings.map((h) => ({
        name: h.name,
        symbol: h.symbol,
        asset_class: h.cls,
        value: h.value,
        weight_pct: h.value / summary.total * 100,
        unrealized_pct: h.cost > 0 ? (h.value - h.cost) / h.cost * 100 : null,
        price_date: accounts.find((a) => a.id === h.id)?.last_priced_at ?? null,
      })),
      accounts_count: summary.accounts,
      price_refresh: { oldest: refresh[0], newest: refresh.at(-1) },
      notes: expect.arrayContaining([expect.any(String)]),
    });
  });

  it("輸出不含帳戶 id", () => {
    const dashboard = buildDashboardData(input);
    const out = JSON.stringify(buildT0Summary(dashboard, { generatedAt, accounts: input.accounts.map((a) => ({ id: a.id, last_priced_at: null, updated_at: null })) }));
    for (const a of input.accounts) expect(out).not.toContain(a.id);
  });

  it("無有效帳戶時保留零金額，缺少依據的比例與時間為 null", () => {
    const dashboard = buildDashboardData({
      ...input, accounts: [], snapRows: [], cfRows: [], incomeRows: [],
    });
    const result = buildT0Summary(dashboard, { generatedAt, accounts: [] });
    expect(result).toMatchObject({
      net_worth: 0, unrealized: { amount: 0, pct: null }, income_total: 0,
      xirr: null, twr: null, max_drawdown: null, accounts_count: 0,
      holdings: [], trend: [], price_refresh: { oldest: null, newest: null },
    });
  });
});
