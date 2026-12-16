// A second Node test reporter consumes structured events, never fixture stdout.
import path from "node:path";
import reviewed from "./reviewed-skips.json" with { type: "json" };

export default async function* requiredTests(events) {
  const live = process.env.FRAMEWORK_LOCAL_DATABASE_TEST === "1";
  const remaining = new Set(live ? reviewed.liveDatabase : []);
  const allowed = new Set(live ? [] : [
    ...reviewed.liveDatabase, ...reviewed.separateOptIn,
    ...(process.platform === "win32" ? reviewed.posixOnly : reviewed.windowsOnly),
  ]);
  let passed = 0;
  for await (const { type, data } of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const { name, file, skip, todo } = data;
    const caseSensitive = name === "runtime read roots reject actual case aliases when the host volume supports them"
      && ["The fixture volume distinguishes path component case.", "The alternate case names a separate directory."].includes(skip);
    if (todo || (skip && !allowed.delete(name) && !caseSensitive)) {
      process.exitCode = 1;
      yield "Unexpected skipped or pending test: " + name + "\n";
    }
    if (!skip && !todo && type === "test:pass" && data.details.type === "test"
        && (!file || path.resolve(name) !== path.resolve(file))) {
      passed++;
      remaining.delete(name);
    }
  }
  if (!passed || remaining.size) {
    process.exitCode = 1;
    yield "Missing required test execution: " + ([...remaining].join(", ") || "empty suite") + "\n";
  }
}
