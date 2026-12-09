import { afterEach, expect, it, vi } from "vitest";
import MonthlyReportPage from "./page";

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("查詢涵蓋台北月底最後一秒的小數時間，並排除次月午夜", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fixtures.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");
  const queries = new Map<string, URLSearchParams>();
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    queries.set(url.pathname, url.searchParams);
    return Response.json([]);
  });

  await MonthlyReportPage({ searchParams: Promise.resolve({ month: "2024-02" }) });

  const end = "lt.2024-03-01T00:00:00+08:00";
  const period = ["gte.2024-02-01T00:00:00+08:00", end];
  expect(queries.get("/rest/v1/transactions")?.getAll("created_at")).toEqual(period);
  expect(queries.get("/rest/v1/decision_reviews")?.getAll("reviewed_at")).toEqual(period);
  expect(queries.get("/rest/v1/accounts")?.get("created_at")).toBe(end);
  expect(queries.get("/rest/v1/account_status_history")?.get("effective_at")).toBe(end);
});
