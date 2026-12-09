// 月報會反覆換算帳戶與狀態日期，整個程序只需一個台北時區格式器。
let taipeiFormatter: Intl.DateTimeFormat | undefined;

export function formatTaipeiDate(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  taipeiFormatter ??= new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" });
  return taipeiFormatter.format(date);
}

export function todayTaipei(): string {
  return formatTaipeiDate(new Date());
}

// 表單 datetime-local 送來的是不帶時區的「YYYY-MM-DDTHH:mm」，使用者填的是台北時間。
// 直接 new Date() 會依主機時區解析：Vercel 是 UTC，晚上補記的時間會整筆晚 8 小時、跨到隔天。
// 沒帶時區的字串補上 +08:00；已帶時區（Z 或 ±HH:mm）的照原樣解析。
const NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;

export function parseTaipeiDateTime(input: string): Date {
  if (!NAIVE_DATETIME.test(input)) return new Date(input);
  const withTime = input.includes("T") ? input : `${input}T00:00`;
  return new Date(`${withTime}+08:00`);
}

/** YYYY-MM-DD 加減天數。 */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
