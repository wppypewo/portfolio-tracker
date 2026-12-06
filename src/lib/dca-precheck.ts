/**
 * 扣款前核對表：定期定額扣款前，把級距判定與各帳戶權重整理成一頁。
 * 純函式，不抓資料也不碰 DB；抓資料在 scripts/dca-precheck.ts。
 *
 * 金額直接用 resolveCronTierAmount 的結果，和扣款日 cron 記帳用的是同一個函式，
 * 所以核對表上的數字就是 StackWorth 當天會記的數字（前提是收盤沒再變）。
 *
 * 用詞原則同 weekly-brief.ts：只陳述規則算出的結果與數字變化，
 * 不寫買進、賣出、加碼、減碼、再平衡這類建議句。
 */

import type { DcaTierStatus } from "./dca-tier-status";
import type { CronTierAmount } from "./recurring-tier-amount";
// 只 import 型別：weekly-brief 會連帶載入 gemini.ts，它的 parameter property
// 語法在 Node 的型別剝除模式下跑不動（scripts/dca-precheck.ts 是直接用 node 執行）。
import type { BriefAccount, BriefSnapshot } from "./weekly-brief";

/** 與 weekly-brief.ts／dashboard-data.ts／alerts-scan.ts 相同的市值口徑。 */
export function valueOf(a: BriefAccount): number {
  if (a.price_market === "manual") return Number(a.manual_value_base ?? 0);
  const unit = Number(a.last_unit_price ?? 0);
  const fx = Number(a.last_fx_rate ?? 1);
  return Number(a.quantity) * unit * fx;
}

/** YYYY-MM-DD 加減天數，與 weekly-brief.ts 的 shiftDate 相同。 */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 權重比較的基準：約一個月前，取每個帳戶 ≤ 這天的最新快照。 */
export const PRECHECK_BASELINE_DAYS = 30;

export type PrecheckPlan = {
  accountName: string;
  symbol: string;
  baseAmount: number;
  dayOfMonth: number;
  nextRunDate: string;
};

export type AllocationRow = {
  accountId: string;
  name: string;
  symbol: string | null;
  valueNow: number;
  weightNowPct: number;
  /** 基準日沒有快照（帳戶較晚建立）時是 null。 */
  valueBase: number | null;
  weightBasePct: number | null;
  /** 權重變化，百分點。基準缺值時是 null。 */
  deltaPp: number | null;
};

export type DcaPrecheck = {
  today: string;
  baselineDate: string;
  plan: PrecheckPlan;
  /** 指標面板上的數字：收盤日、回撤、乖離、級距名稱。 */
  tier: DcaTierStatus;
  /** 扣款日 cron 會用的金額；算不出來時 kind 是 error。 */
  amount: CronTierAmount;
  allocation: {
    totalNow: number;
    totalBase: number | null;
    rows: AllocationRow[];
  };
  /**
   * 要抓價的帳戶（非手動、有代號、啟用中）最早與最晚的 updated_at。
   * 每日 cron 與手動刷新都會改寫它們，只能用來推算 cron 有沒有跑；HTML 不顯示。
   */
  priceRefresh?: {
    accounts: number;
    oldestUpdatedAt: string | null;
    newestUpdatedAt: string | null;
  };
};

export function buildAllocation(input: {
  accounts: readonly BriefAccount[];
  snapshots: readonly BriefSnapshot[];
  baselineDate: string;
}): DcaPrecheck["allocation"] {
  const active = new Set(input.accounts.map((a) => a.id));

  // 每個帳戶取 ≤ 基準日的最新快照（與 weekly-brief 的週初口徑相同）
  const baseline = new Map<string, BriefSnapshot>();
  for (const s of input.snapshots) {
    if (!active.has(s.account_id) || s.snapshot_date > input.baselineDate) continue;
    const prev = baseline.get(s.account_id);
    if (!prev || s.snapshot_date > prev.snapshot_date) baseline.set(s.account_id, s);
  }

  const nowValues = input.accounts.map((a) => {
    const v = valueOf(a);
    return Number.isFinite(v) ? v : 0;
  });
  const totalNow = nowValues.reduce((sum, v) => sum + v, 0);

  // 基準總額只在每個帳戶都有基準快照時才算；缺一個就比不出權重變化
  const allHaveBase = input.accounts.every((a) => baseline.has(a.id));
  const totalBase = allHaveBase
    ? input.accounts.reduce(
        (sum, a) => sum + Number(baseline.get(a.id)?.value_base ?? 0),
        0,
      )
    : null;

  const rows = input.accounts.map((a, i): AllocationRow => {
    const valueNow = nowValues[i];
    const weightNowPct = totalNow > 0 ? (valueNow / totalNow) * 100 : 0;
    const snap = baseline.get(a.id);
    const valueBase = snap ? Number(snap.value_base) : null;
    const weightBasePct =
      valueBase !== null && totalBase !== null && totalBase > 0
        ? (valueBase / totalBase) * 100
        : null;
    return {
      accountId: a.id,
      name: a.name,
      symbol: a.symbol,
      valueNow,
      weightNowPct,
      valueBase,
      weightBasePct,
      deltaPp: weightBasePct === null ? null : weightNowPct - weightBasePct,
    };
  });

  rows.sort((x, y) => y.valueNow - x.valueNow);
  return { totalNow, totalBase, rows };
}

export function baselineDateFor(today: string): string {
  return shiftDate(today, -PRECHECK_BASELINE_DAYS);
}

// ---- HTML ----

const escapeHtml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const twd = (n: number) => `NT$${Math.round(n).toLocaleString("en-US")}`;
const pct = (n: number, digits = 2) => `${n.toFixed(digits)}%`;
const pp = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)} pp`;

function tierSection(r: DcaPrecheck): string {
  const t = r.tier;
  const a = r.amount;
  const amountLine =
    a.kind === "tiered"
      ? `<p class="amount">${twd(a.amount)}</p>
         <p class="sub">基準 ${twd(r.plan.baseAmount)} × ${a.multiplier} 倍，取整到百元（依 ${escapeHtml(a.asOf)} 收盤）</p>`
      : a.kind === "fixed"
        ? `<p class="amount warn">這個計畫沒有設級距</p>
           <p class="sub">StackWorth 會照固定金額 ${twd(r.plan.baseAmount)} 記帳</p>`
        : `<p class="amount warn">無法判定</p>
           <p class="sub">${escapeHtml(a.error)}。規則算不出來時不給金額，請到 TradingView 指標面板自行核對。</p>`;

  const detail = t.ok
    ? `<table>
        <tr><th>判定依據的收盤日</th><td>${escapeHtml(t.asOf)}</td></tr>
        <tr><th>相對前高（${escapeHtml(t.highDate)}）</th><td>${pct(t.drawdownPct)}</td></tr>
        <tr><th>相對 ${t.maLength} 日均線</th><td>${t.maPremiumPct === null ? "交易日數不足，無法計算" : pct(t.maPremiumPct)}</td></tr>
        <tr><th>級距</th><td>${escapeHtml(t.tierLabel)}（${t.multiplier} 倍）</td></tr>
        <tr><th>含息還原</th><td>${t.dividendCount} 次除權息</td></tr>
      </table>`
    : `<p class="warn">指標數值無法計算：${escapeHtml(t.error)}</p>`;

  return `<section>
    <h2>${escapeHtml(r.plan.symbol)} 本月級距</h2>
    <p class="sub">${escapeHtml(r.plan.accountName)}｜每月 ${r.plan.dayOfMonth} 日｜下次扣款 ${escapeHtml(r.plan.nextRunDate)}</p>
    ${amountLine}
    ${detail}
    <p class="note">這是 TradingView「DCA 七級距加減碼 v2（含息序列）」規則套在 FinMind 含息序列上的計算結果，不是投資建議。</p>
  </section>`;
}

function allocationSection(r: DcaPrecheck): string {
  const al = r.allocation;
  const rows = al.rows
    .map(
      (row) => `<tr>
        <td>${escapeHtml(row.name)}${row.symbol ? ` <span class="sym">${escapeHtml(row.symbol)}</span>` : ""}</td>
        <td class="num">${twd(row.valueNow)}</td>
        <td class="num">${pct(row.weightNowPct, 1)}</td>
        <td class="num">${row.weightBasePct === null ? "—" : pct(row.weightBasePct, 1)}</td>
        <td class="num">${row.deltaPp === null ? "—" : pp(row.deltaPp)}</td>
      </tr>`,
    )
    .join("");
  const baseNote =
    al.totalBase === null
      ? "有帳戶在基準日沒有快照，權重變化只列得出來的部分，基準權重無法比較。"
      : `基準日總市值 ${twd(al.totalBase)}。`;
  return `<section>
    <h2>各帳戶權重</h2>
    <p class="sub">現在總市值 ${twd(al.totalNow)}｜基準：每個帳戶 ≤ ${escapeHtml(r.baselineDate)} 的最新快照。${baseNote}</p>
    <table class="alloc">
      <tr><th>帳戶</th><th class="num">市值</th><th class="num">權重</th><th class="num">基準權重</th><th class="num">變化</th></tr>
      ${rows}
    </table>
  </section>`;
}

export function renderDcaPrecheckHtml(r: DcaPrecheck): string {
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>扣款前核對表 ${escapeHtml(r.today)}</title>
<style>
  body { font-family: -apple-system, "PingFang TC", "Noto Sans TC", sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; color: #1f2328; line-height: 1.6; }
  h1 { font-size: 1.4rem; margin-bottom: .25rem; }
  h2 { font-size: 1.1rem; margin: 1.75rem 0 .25rem; }
  .sub, .note { color: #59636e; font-size: .9rem; margin: .25rem 0; }
  .amount { font-size: 2rem; font-weight: 700; margin: .5rem 0 0; font-variant-numeric: tabular-nums; }
  .warn { color: #9a6700; }
  table { border-collapse: collapse; width: 100%; margin-top: .5rem; font-size: .95rem; }
  th, td { text-align: left; padding: .35rem .5rem; border-bottom: 1px solid #d1d9e0; }
  th { font-weight: 600; color: #59636e; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .sym { color: #59636e; font-size: .85rem; }
  ol { padding-left: 1.25rem; }
</style>
</head>
<body>
  <h1>扣款前核對表</h1>
  <p class="sub">產生日 ${escapeHtml(r.today)}（台北時間）</p>
  ${tierSection(r)}
  ${allocationSection(r)}
  <section>
    <h2>扣款前自己確認</h2>
    <ol>
      <li>券商 App 裡這期的扣款金額，和上面的金額一致。</li>
      <li>交割帳戶餘額夠扣。</li>
      <li>判定依據的收盤日是最近一個交易日；不是的話，到 TradingView 指標面板再看一次。</li>
    </ol>
  </section>
</body>
</html>
`;
}
