// 讓 Node 直接跑 src/ 底下的 TypeScript（scripts/dca-precheck.ts 用）。
// Node 23.6 起內建型別剝除，但不認得 tsconfig 的 `@/` 別名，也不會替
// 無副檔名的 import 補 `.ts`。這支 hook 只補這兩件事，不轉譯任何語法，
// 所以被載入的檔只能用可剝除的 TS 語法（不能有 enum、namespace）。
//
// 用法：node --import ./scripts/ts-path-hooks.mjs scripts/xxx.ts
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    let spec = specifier;
    // `@/x` → <repo>/src/x
    if (spec.startsWith("@/")) {
      spec = pathToFileURL(path.join(root, "src", spec.slice(2))).href;
    }

    const isLocal =
      spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("file:");
    if (isLocal && path.extname(spec) === "" && context.parentURL) {
      const base = spec.startsWith("file:")
        ? fileURLToPath(spec)
        : fileURLToPath(new URL(spec, context.parentURL));
      for (const suffix of [".ts", ".tsx", "/index.ts"]) {
        if (existsSync(base + suffix)) {
          return nextResolve(pathToFileURL(base + suffix).href, context);
        }
      }
    }
    return nextResolve(spec, context);
  },
});
