// npm run -s t0:summary：使用 service client 讀取單一使用者的首頁資料。
import { registerHooks } from "node:module";
import type {
  AccountRow,
  CashflowRow,
  IncomeRow,
  SnapshotRow,
} from "@/lib/dashboard-data";
import { fetchAllPages } from "@/lib/supabase/paginate";
import { createServiceClient } from "@/lib/supabase/service";
import { buildT0Summary } from "@/lib/t0-summary";

class SummaryError extends Error {}

function rows<T>(label: string, result: { data: T[]; error: unknown; truncated: boolean }) {
  if (result.error) throw new SummaryError(`查詢${label}失敗。`);
  if (result.truncated) throw new SummaryError(`${label}資料超過分頁上限。`);
  return result.data;
}

// Node 會把 dashboard-data 的行內型別匯入保留成空匯入，進而載入 TSX。
// 僅在載入這個模組時，把該匯入指向儀表板實際宣告型別的 .ts 檔。
async function loadDashboard() {
  const dashboardUrl = import.meta.resolve("@/lib/dashboard-data");
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === dashboardUrl && specifier === "@/components/dashboard/DashboardClient") {
        return nextResolve("@/components/dashboard/types", context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    return await import("@/lib/dashboard-data");
  } finally {
    hook.deregister();
  }
}

async function main() {
  const { buildDashboardData } = await loadDashboard();
  const db = createServiceClient();
  // 首頁靠 RLS 限制使用者；服務端金鑰需先確定唯一的個人檔案。
  const profile = await db.from("profiles").select("id,allocation_targets").single();
  if (profile.error || !profile.data) throw new SummaryError("無法取得唯一的使用者設定。");
  const userId = profile.data.id;
  const accounts = rows("帳戶", await fetchAllPages<AccountRow & { updated_at: string }>((from, to) =>
    db.from("accounts")
      .select("id,name,asset_class,price_market,symbol,quantity,native_currency,last_unit_price,last_fx_rate,manual_value_base,last_priced_at,cost_basis_twd,realized_pnl_twd,status,updated_at")
      .eq("user_id", userId).order("created_at").order("id").range(from, to),
  ));
  const ids = accounts.filter((a) => a.status !== "archived").map((a) => a.id);
  const [cfRows, incomeRows, snapRows] = ids.length ? await Promise.all([
    fetchAllPages<CashflowRow>((from, to) =>
      db.from("transactions").select("created_at,cashflow_twd")
        .eq("user_id", userId).in("account_id", ids).not("cashflow_twd", "is", null)
        .order("id").range(from, to),
    ).then((result) => rows("現金流", result)),
    fetchAllPages<IncomeRow>((from, to) =>
      db.from("transactions").select("created_at,type,cashflow_twd")
        .eq("user_id", userId).in("account_id", ids).in("type", ["dividend", "interest"])
        .order("id").range(from, to),
    ).then((result) => rows("股息與利息", result)),
    fetchAllPages<SnapshotRow>((from, to) =>
      db.from("account_snapshots").select("account_id,snapshot_date,value_base")
        .eq("user_id", userId).in("account_id", ids)
        .order("snapshot_date").order("account_id").range(from, to),
    ).then((result) => rows("帳戶快照", result)),
  ]) : [[], [], []];

  const now = new Date();
  const dashboard = buildDashboardData({
    accounts, cfRows, incomeRows, snapRows,
    includeArchivedHoldings: false,
    allocationTargets: profile.data.allocation_targets ?? {},
    bench: { tw0050: [], spy: [], qqq: [], btc: [] },
    fxHistory: [],
    now,
    today: now.toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" }),
  });
  console.log(JSON.stringify(buildT0Summary(dashboard, { accounts, generatedAt: now.toISOString() })));
}

main().catch((error: unknown) => {
  console.error(error instanceof SummaryError ? error.message : "建立摘要失敗，請檢查 Supabase 設定與連線。");
  process.exitCode = 1;
});
