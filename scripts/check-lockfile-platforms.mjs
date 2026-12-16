import { fileURLToPath } from "node:url";

process.env.FRAMEWORK_REPOSITORY_ROOT = fileURLToPath(new URL("../", import.meta.url));
await import("../packages/aws-studio/cli/check-lockfile-platforms.mjs");
