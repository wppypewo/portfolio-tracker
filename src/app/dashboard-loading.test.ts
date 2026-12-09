import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Home from "./page";
import { fetchUsDailyClose } from "@/lib/prices/twelvedata";
import { fetchUsdTwdHistory } from "@/lib/prices/fx";
import { fetchTwDailyClose } from "@/lib/prices/finmind";
import { fetchBtcDailyCloseTwd } from "@/lib/prices/coingecko";
import { buildDemoInputs } from "@/lib/demo-data";

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  useRouter: () => ({}),
}));
vi.mock("@/lib/prices/twelvedata");
vi.mock("@/lib/prices/fx");
vi.mock("@/lib/prices/finmind");
vi.mock("@/lib/prices/coingecko");

function servePortfolio(failSecondPage = false) {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixtures.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");
  const { accounts, snapRows } = buildDemoInputs("2025-01-10");
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    switch (url.pathname) {
      case "/rest/v1/accounts":
        return Response.json(accounts);
      case "/rest/v1/account_snapshots":
        if (Number(url.searchParams.get("offset")) > 0) {
          return failSecondPage
            ? Response.json({ message: "snapshot read failed" }, { status: 400 })
            : Response.json([]);
        }
        return Response.json(snapRows);
      case "/rest/v1/profiles":
        return Response.json({ allocation_targets: {} });
      case "/rest/v1/transactions":
        return Response.json([]);
      default:
        throw new Error(`未預期的測試請求：${url.pathname}`);
    }
  }));
}

beforeEach(() => {
  vi.mocked(fetchUsDailyClose).mockResolvedValue([]);
  vi.mocked(fetchUsdTwdHistory).mockResolvedValue([]);
  vi.mocked(fetchTwDailyClose).mockResolvedValue([]);
  vi.mocked(fetchBtcDailyCloseTwd).mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("首頁資料載入", () => {
  it("報價未完成時即可渲染淨值與持倉，每個來源只啟動既有的讀取", async () => {
    servePortfolio();
    let finish!: (rows: { date: string; close: number }[]) => void;
    vi.mocked(fetchTwDailyClose).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    try {
      const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({}) }));
      expect(html).toContain("總淨資產");
      expect(html).toContain("美股 ETF");
      expect(html).toContain("大盤對照");
      expect(fetchUsDailyClose).toHaveBeenCalledTimes(2);
      expect(fetchTwDailyClose).toHaveBeenCalledTimes(1);
      expect(fetchBtcDailyCloseTwd).toHaveBeenCalledTimes(1);
      expect(fetchUsdTwdHistory).toHaveBeenCalledTimes(1);
    } finally {
      finish([]);
    }
  });

  it("快照讀到中途失敗時，交由頁面提供重試", async () => {
    servePortfolio(true);
    await expect(Home({ searchParams: Promise.resolve({}) })).rejects.toThrow("資料不完整");
    expect(fetchTwDailyClose).not.toHaveBeenCalled();
  });
});
