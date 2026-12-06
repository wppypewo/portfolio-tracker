/**
 * 扣款前核對表（唯讀）：抓最新含息序列算本月級距，讀各帳戶權重，輸出 JSON 與一頁 HTML。
 * JSON 另附抓價帳戶最早／最晚的更新時間（priceRefresh），給外部推算每日刷新 cron 有沒有跑。
 *
 * 用法（在 repo 根目錄，需要 Node 23.6 以上）：
 *   npm run -s dca:precheck -- [--symbol 0050] [--html <輸出路徑>]
 *
 * - 讀 .env.local 的 SUPABASE_SECRET_KEY（繞過 RLS），只做 select，不寫任何資料表；
 *   唯一的寫入是 consumeApiQuota 在 api_usage 記 FinMind 用量，與網站抓價同一套額度。
 * - 金額用 resolveCronTierAmount，和扣款日 cron 記帳是同一個函式。
 * - 核對表含個人持倉金額，--html 請寫到 repo 以外的位置。
 *
 * 結束碼：0 = 產出完成（金額算不出來時頁面會寫「無法判定」，仍算完成）；1 = 查詢或設定錯誤。
 */

import { writeFileSync } from "node:fs";
import { createServiceClient } from "@/lib/supabase/service";
import { todayTaipei } from "@/lib/dates";
import { fetchTwTotalReturnSeries } from "@/lib/prices/finmind-total-return";
import {
  memoizeSeriesLoader,
  resolveCronTierAmount,
} from "@/lib/recurring-tier-amount";
import {
  buildDcaTierStatus,
  dcaTierFetchErrorMessage,
  type DcaTierStatus,
} from "@/lib/dca-tier-status";
import { DEFAULT_DCA_TIER_CONFIG } from "@/lib/dca-tiers";
import { parseStoredDcaTierConfig } from "@/lib/schemas/domain/dca-tier-config";
import type { BriefAccount, BriefSnapshot } from "@/lib/weekly-brief";
import {
  baselineDateFor,
  buildAllocation,
  renderDcaPrecheckHtml,
  shiftDate,
  type DcaPrecheck,
} from "@/lib/dca-precheck";

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(message: string): never {
  console.error(`[dca-precheck] ${message}`);
  process.exit(1);
}

const ACCOUNT_COLUMNS =
  "id,user_id,name,asset_class,price_market,symbol,quantity,last_unit_price,last_fx_rate,manual_value_base,status";

type AccountRow = BriefAccount & { user_id: string; status: string };

async function main() {
  const symbol = argValue("--symbol") ?? "0050";
  const htmlPath = argValue("--html");
  const today = todayTaipei();
  const supabase = createServiceClient();

  // 1. 找掛在這檔標的上、仍啟用的定期定額計畫
  const plans = await supabase
    .from("recurring_plans")
    .select("id,user_id,account_id,amount_twd,day_of_month,next_run_date,tier_config")
    .eq("active", true);
  if (plans.error) fail(`查詢定期定額計畫失敗 code=${plans.error.code ?? "unknown"}`);

  const planAccounts = await supabase
    .from("accounts")
    .select(ACCOUNT_COLUMNS)
    .in(
      "id",
      (plans.data ?? []).map((p) => p.account_id),
    );
  if (planAccounts.error) fail(`查詢帳戶失敗 code=${planAccounts.error.code ?? "unknown"}`);

  const accountById = new Map(
    ((planAccounts.data ?? []) as AccountRow[]).map((a) => [a.id, a]),
  );
  const matches = (plans.data ?? []).filter((p) => {
    const a = accountById.get(p.account_id);
    return a && a.status === "active" && a.symbol === symbol;
  });
  if (matches.length === 0) fail(`找不到 ${symbol} 的啟用中定期定額計畫`);
  if (matches.length > 1) {
    fail(`${symbol} 有 ${matches.length} 個啟用中的計畫，請先在 StackWorth 確認只留一個`);
  }
  const plan = matches[0];
  const planAccount = accountById.get(plan.account_id)!;

  // 2. 級距：同一份序列給「指標數值」與「扣款金額」用，只扣一次 FinMind 額度
  const loadSeries = memoizeSeriesLoader((s: string) =>
    fetchTwTotalReturnSeries(s, { fresh: true }),
  );
  const amount = await resolveCronTierAmount({
    plan: {
      amount_twd: plan.amount_twd,
      tier_config: plan.tier_config,
      next_run_date: plan.next_run_date,
    },
    account: { price_market: planAccount.price_market, symbol: planAccount.symbol },
    today,
    loadSeries,
  });

  const stored = parseStoredDcaTierConfig(plan.tier_config);
  let tier: DcaTierStatus;
  if (stored.kind === "invalid") {
    tier = { ok: false, error: "級距設定格式無效" };
  } else {
    // 沒設級距的計畫仍列出指標數值，用預設門檻
    const config = stored.kind === "none" ? DEFAULT_DCA_TIER_CONFIG : stored.config;
    try {
      tier = buildDcaTierStatus(await loadSeries(symbol), config, Number(plan.amount_twd));
    } catch (error) {
      tier = { ok: false, error: dcaTierFetchErrorMessage(error) };
    }
  }

  // 3. 權重：這位使用者所有 active 帳戶，對照約一個月前的快照
  const baselineDate = baselineDateFor(today);
  const [accounts, snapshots] = await Promise.all([
    supabase
      .from("accounts")
      .select(ACCOUNT_COLUMNS)
      .eq("user_id", plan.user_id)
      .eq("status", "active"),
    supabase
      .from("account_snapshots")
      .select("account_id,snapshot_date,value_base")
      .eq("user_id", plan.user_id)
      .gte("snapshot_date", shiftDate(baselineDate, -15))
      .lte("snapshot_date", baselineDate),
  ]);
  // 4. 價格刷新：每日 cron 與手動刷新都會改寫要抓價的帳戶（條件同 refreshAccountPrices），
  //    updated_at 是寫入當下的時間。給外部推算 cron 有沒有跑，兩者無法區分。
  const priced = await supabase
    .from("accounts")
    .select("updated_at")
    .eq("user_id", plan.user_id)
    .eq("status", "active")
    .neq("price_market", "manual")
    .not("symbol", "is", null);
  if (priced.error) fail(`查詢抓價帳戶失敗 code=${priced.error.code ?? "unknown"}`);
  const stamps = (priced.data ?? []).map((r) => String(r.updated_at)).sort();
  if (accounts.error) fail(`查詢帳戶失敗 code=${accounts.error.code ?? "unknown"}`);
  if (snapshots.error) fail(`查詢快照失敗 code=${snapshots.error.code ?? "unknown"}`);

  const report: DcaPrecheck = {
    today,
    baselineDate,
    plan: {
      accountName: planAccount.name,
      symbol,
      baseAmount: Number(plan.amount_twd),
      dayOfMonth: plan.day_of_month,
      nextRunDate: plan.next_run_date,
    },
    tier,
    // cause 是原始例外，可能帶上游細節，不輸出
    amount: amount.kind === "error" ? { kind: "error", error: amount.error } : amount,
    allocation: buildAllocation({
      accounts: (accounts.data ?? []) as AccountRow[],
      snapshots: (snapshots.data ?? []) as BriefSnapshot[],
      baselineDate,
    }),
    priceRefresh: {
      accounts: stamps.length,
      oldestUpdatedAt: stamps[0] ?? null,
      newestUpdatedAt: stamps.at(-1) ?? null,
    },
  };

  if (htmlPath) writeFileSync(htmlPath, renderDcaPrecheckHtml(report), "utf-8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
