import { describe, expect, it } from "vitest";
import {
  baselineDateFor,
  buildAllocation,
  renderDcaPrecheckHtml,
  type DcaPrecheck,
} from "./dca-precheck";
import type { BriefAccount } from "./weekly-brief";

const account = (over: Partial<BriefAccount>): BriefAccount => ({
  id: "a",
  name: "帳戶",
  asset_class: "stock",
  price_market: "tw",
  symbol: null,
  quantity: 0,
  last_unit_price: null,
  last_fx_rate: 1,
  manual_value_base: null,
  ...over,
});

describe("buildAllocation", () => {
  const accounts = [
    account({ id: "tw", name: "0050", symbol: "0050", quantity: 100, last_unit_price: 60 }), // 6,000
    account({ id: "us", name: "QQQM", symbol: "QQQM", price_market: "us", quantity: 2, last_unit_price: 100, last_fx_rate: 20 }), // 4,000
  ];

  it("權重依現值計算，基準取 ≤ 基準日的最新快照", () => {
    const result = buildAllocation({
      accounts,
      baselineDate: "2026-11-12",
      snapshots: [
        { account_id: "tw", snapshot_date: "2026-11-10", value_base: 1000 },
        { account_id: "tw", snapshot_date: "2026-11-12", value_base: 5000 },
        { account_id: "tw", snapshot_date: "2026-11-13", value_base: 9999 }, // 晚於基準日，不採用
        { account_id: "us", snapshot_date: "2026-11-11", value_base: 5000 },
      ],
    });
    expect(result.totalNow).toBe(10000);
    expect(result.totalBase).toBe(10000);
    expect(result.rows.map((r) => r.accountId)).toEqual(["tw", "us"]);
    expect(result.rows[0].weightNowPct).toBeCloseTo(60);
    expect(result.rows[0].weightBasePct).toBeCloseTo(50);
    expect(result.rows[0].deltaPp).toBeCloseTo(10);
    expect(result.rows[1].deltaPp).toBeCloseTo(-10);
  });

  it("有帳戶缺基準快照時不算基準權重", () => {
    const result = buildAllocation({
      accounts,
      baselineDate: "2026-11-12",
      snapshots: [{ account_id: "tw", snapshot_date: "2026-11-12", value_base: 5000 }],
    });
    expect(result.totalBase).toBeNull();
    expect(result.rows.every((r) => r.weightBasePct === null && r.deltaPp === null)).toBe(true);
    expect(result.rows.find((r) => r.accountId === "tw")?.valueBase).toBe(5000);
  });

  it("基準日往前 30 天", () => {
    expect(baselineDateFor("2026-12-12")).toBe("2026-11-12");
  });
});

describe("renderDcaPrecheckHtml", () => {
  const base: DcaPrecheck = {
    today: "2026-12-12",
    baselineDate: "2026-11-12",
    plan: { accountName: "<0050>", symbol: "0050", baseAmount: 8000, dayOfMonth: 15, nextRunDate: "2026-12-15" },
    tier: {
      ok: true,
      asOf: "2026-12-11",
      drawdownPct: -3.2,
      highDate: "2026-11-01",
      maPremiumPct: 12.5,
      maLength: 200,
      tierKind: "premium",
      tierLabel: "高於均線 10~20%",
      multiplier: 0.9,
      suggestedAmount: 7200,
      dividendCount: 40,
    },
    amount: { kind: "tiered", amount: 7200, multiplier: 0.9, asOf: "2026-12-11" },
    allocation: { totalNow: 10000, totalBase: null, rows: [] },
  };

  it("寫出金額、級距並跳脫 HTML", () => {
    const html = renderDcaPrecheckHtml(base);
    expect(html).toContain("NT$7,200");
    expect(html).toContain("高於均線 10~20%");
    expect(html).toContain("&lt;0050&gt;");
    expect(html).not.toContain("<0050>");
  });

  it("算不出金額時寫無法判定，不出現金額", () => {
    const html = renderDcaPrecheckHtml({
      ...base,
      amount: { kind: "error", error: "抓不到歷史股價" },
    });
    expect(html).toContain("無法判定");
    expect(html).toContain("抓不到歷史股價");
    expect(html).not.toContain("NT$7,200");
  });

  it("不寫操作建議用語", () => {
    // 指標名稱與免責句本身含這些字，先拿掉再檢查其餘文字
    const html = renderDcaPrecheckHtml(base)
      .replace("DCA 七級距加減碼 v2", "")
      .replace("不是投資建議", "");
    for (const word of ["建議", "加碼", "減碼", "買進", "賣出", "再平衡"]) {
      expect(html).not.toContain(word);
    }
  });
});
