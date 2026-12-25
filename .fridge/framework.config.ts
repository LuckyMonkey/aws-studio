import { defineFrameworkConfig } from "aws-studio/config";

// The fridge runs Studio as a read-only visualizer: the Fridge lenses come from plugins,
// so the project Studio opens is deliberately empty (no workloads, nothing to deploy).
const framework = defineFrameworkConfig({
  defaults: { lambda: { runtime: "nodejs24", packaging: "zip", architecture: "arm64", memorySize: 128, timeoutSeconds: 10, bundling: {} } },
  http: [],
  webSocket: [],
  events: [],
  services: [],
});

export default framework;
