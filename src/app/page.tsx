import { fetchAllPages } from "@/lib/supabase/paginate";
import { createClient } from "@/lib/supabase/server";
import { AppHeader } from "@/components/AppHeader";
import { QuickAddFab } from "@/components/QuickAddFab";
import { DashboardClient } from "@/components/dashboard/DashboardClient";
import {
  buildDashboardOverview,
  buildDashboardComparison,
  type AccountRow,
  type CashflowRow,
  type IncomeRow,
  type SnapshotRow,
} from "@/lib/dashboard-data";
import { fetchUsDailyClose } from "@/lib/prices/twelvedata";
import { fetchUsdTwdHistory } from "@/lib/prices/fx";
import { fetchTwDailyClose } from "@/lib/prices/finmind";
import { fetchBtcDailyCloseTwd } from "@/lib/prices/coingecko";
import { getUnreadCount } from "@/lib/notifications";
import { isAdmin } from "@/lib/admin";
import { WEEKLY_BRIEF_TYPE } from "@/lib/weekly-brief";
import type { AiBrief } from "@/components/dashboard/AiPanel";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ archived?: string }>;
}) {
  const params = await searchParams;
  const showArchived = params.archived === "1";

  const supabase = await createClient();
  const [
    {
      data: { user },
    },
    unreadCount,
    { data: accounts, error: accountsError },
  ] = await Promise.all([
    supabase.auth.getUser(),
    getUnreadCount(),
    supabase
      .from("accounts")
      .select(
        "id,name,asset_class,price_market,symbol,quantity,native_currency,last_unit_price,last_fx_rate,manual_value_base,last_priced_at,cost_basis_twd,realized_pnl_twd,status",
      )
      .order("created_at", { ascending: true }),
  ]);

  if (accountsError) throw new Error("無法讀取總覽帳戶");
  const allAccounts = (accounts ?? []) as AccountRow[];
  const activeAccounts = allAccounts.filter((account) => account.status !== "archived");
  const activeAccountIds = activeAccounts.map((account) => account.id);

  // 總覽金融指標只使用 active portfolio；封存切換只影響持倉帳本。
  const hasActive = activeAccountIds.length > 0;
  const admin = isAdmin(user?.email);
  const [cashflowResult, incomeResult, profileResult, snapshotResult, briefResult] =
    await Promise.all([
      hasActive
        ? fetchAllPages<CashflowRow>(async (from, to) => {
            const res = await supabase
              .from("transactions")
              .select("created_at,cashflow_twd")
              .not("cashflow_twd", "is", null)
              .in("account_id", activeAccountIds)
              .order("id", { ascending: true })
              .range(from, to);
            return { data: res.data as CashflowRow[] | null, error: res.error };
          })
        : Promise.resolve({ data: [] as CashflowRow[], error: null, truncated: false }),
      hasActive
        ? fetchAllPages<IncomeRow>(async (from, to) => {
            const res = await supabase
              .from("transactions")
              .select("created_at,type,cashflow_twd")
              .in("type", ["dividend", "interest"])
              .in("account_id", activeAccountIds)
              .order("id", { ascending: true })
              .range(from, to);
            return { data: res.data as IncomeRow[] | null, error: res.error };
          })
        : Promise.resolve({ data: [] as IncomeRow[], error: null, truncated: false }),
      supabase.from("profiles").select("allocation_targets").single(),
      // 逐頁取。這份快照是首頁淨值曲線與 TWR / XIRR / Sharpe / 回撤的來源，
      // 每天每帳戶一列，10 個帳戶約 100 天就撞到 max-rows 的 1000 列硬上限。
      // 而且排序是由舊到新，被砍掉的是最新那段——曲線會停在幾個月前，
      // 指標照樣算得出數字，只是全部錯的，畫面上沒有任何徵兆。
      hasActive
        ? fetchAllPages<SnapshotRow>(async (from, to) => {
            const res = await supabase
              .from("account_snapshots")
              .select("account_id,snapshot_date,value_base")
              .in("account_id", activeAccountIds)
              .order("snapshot_date", { ascending: true })
              .order("account_id", { ascending: true })
              .range(from, to);
            return { data: res.data as SnapshotRow[] | null, error: res.error };
          })
        : Promise.resolve({ data: [] as SnapshotRow[], error: null, truncated: false }),
      // 首頁 AI 區塊要的最新一份週報；非 admin 不查。讀失敗不擋首頁，
      // 但要跟「還沒有週報」分開顯示，否則看起來像排程沒跑。
      admin
        ? supabase
            .from("notifications")
            .select("title,body")
            .eq("type", WEEKLY_BRIEF_TYPE)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
  if ([cashflowResult, incomeResult, snapshotResult].some((result) => result.error || result.truncated)) {
    throw new Error("總覽的現金流或快照資料不完整");
  }
  const brief = (briefResult.data ?? null) as AiBrief;
  const briefFailed = briefResult.error != null;

  const snapshotRows = snapshotResult.data;
  const targets =
    ((profileResult.data?.allocation_targets ?? {}) as Record<string, number>) ||
    {};

  // 快照查詢依日期排序。先開始報價讀取，和組合運算共用同一次請求。
  const firstDate = snapshotRows[0]?.snapshot_date;
  const marketInputs = firstDate && firstDate !== snapshotRows.at(-1)?.snapshot_date
    ? loadMarketInputs(firstDate)
    : null;
  const { overview, twrIndexSeries } = buildDashboardOverview({
    accounts: allAccounts,
    includeArchivedHoldings: showArchived,
    cfRows: cashflowResult.data,
    incomeRows: incomeResult.data,
    allocationTargets: targets,
    snapRows: snapshotRows,
  });
  const comparison = marketInputs
    ? marketInputs.then((inputs) => buildDashboardComparison(twrIndexSeries, inputs))
    : { perf: [], hasPerf: false };

  return (
    <div className="min-h-dvh bg-[var(--c-page)] text-[var(--c-text)]">
      <AppHeader
        active="portfolio"
        userEmail={user?.email}
        unreadCount={unreadCount}
      />
      <QuickAddFab
        accounts={activeAccounts
          .filter((account) => account.price_market !== "manual")
          .map((account) => ({
            id: account.id,
            name: account.name,
            symbol: account.symbol,
            price_market: account.price_market,
            native_currency: account.native_currency,
            last_unit_price: account.last_unit_price,
            last_fx_rate: account.last_fx_rate,
          }))}
      />

      <main id="main" tabIndex={-1} className="mx-auto max-w-[1200px] px-4 pb-28 pt-5 sm:px-6 sm:pt-7 lg:px-7 lg:pt-8">
        <DashboardClient data={overview} comparison={comparison} ai={admin ? { brief, briefFailed } : undefined} />
      </main>
    </div>
  );
}

async function loadMarketInputs(startDate: string) {
  const [tw0050, spy, qqq, btc, fxHistory] = await Promise.all([
    fetchTwDailyClose("0050", startDate),
    fetchUsDailyClose("SPY", startDate),
    fetchUsDailyClose("QQQ", startDate),
    fetchBtcDailyCloseTwd(startDate),
    fetchUsdTwdHistory(startDate),
  ]);
  const missing: string[] = [];
  if (!spy.length || !qqq.length || !fxHistory.length) {
    missing.push(process.env.TWELVE_DATA_API_KEY ? "SPY/QQQ" : "SPY/QQQ（未設定 TWELVE_DATA_API_KEY）");
  }
  if (!tw0050.length) missing.push("0050");
  if (!btc.length) missing.push("BTC");
  return {
    bench: { tw0050, spy, qqq, btc },
    fxHistory,
    benchNotice: missing.length ? `${missing.join("、")} 目前取不到資料，對照線會缺席` : null,
  };
}
