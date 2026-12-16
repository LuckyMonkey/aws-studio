import assert from "./support/assert";
import { test } from "node:test";
import { cornerBadges, iconBadges } from "../src/scene/build";

test("DOM icons take the map's corner badges, with an endpoint's service artwork in the right corner", () => {
  assert.deepEqual(iconBadges({ roleIcon: "event" }), { right: "event" });
  assert.deepEqual(iconBadges({ roleIcon: "webSocket", frameworkManaged: true }), { right: "webSocket", left: "managed" }, "ownership takes the other corner");
  assert.deepEqual(iconBadges({ roleIcon: "managed", frameworkManaged: true }), { right: "managed" }, "the lock alone stays in the right corner");
  assert.deepEqual(iconBadges({ roleIcon: "bucket", serviceIcon: "/icons/aws/s3.svg" }), { right: "bucket", artwork: "/icons/aws/s3.svg" });
  const issue = { severity: "warning", badge: "unattached" } as unknown as NonNullable<Parameters<typeof cornerBadges>[0]["issues"]>[number];
  assert.deepEqual(iconBadges({ roleIcon: "bucket", serviceIcon: "/icons/aws/s3.svg", issues: [issue] }), { right: "unattached", left: "bucket" },
    "an issue takes the right corner, the role moves left, and service art never paints the issue badge");
  for (const item of [{}, { roleIcon: "agent" as const, frameworkManaged: true as const }])
    assert.deepEqual({ right: iconBadges(item).right, left: iconBadges(item).left }, { right: cornerBadges(item).right, left: cornerBadges(item).left }, "the same rule as the canvas");
});
