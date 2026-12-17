---
name: debug-a-request
description: Diagnose failed, slow or missing requests and interpret local execution evidence.
---
Start with the route, authorizer and handler. Check source mode, runtime status and collection, then compare executions, logs and the relevant trace. Use the same run, resource and request or invocation ID. Keep separate calls separate even when timestamps are close.

Report observed status, duration, time and trace identity. A normal Lambda return can carry HTTP 401, 403 or 500. handler-result means a response-shaped return, integration-returned means an integration result, gateway-response means an observed HTTP response. Only the last establishes the gateway outcome. Acceptance of async work gives no completion evidence.

An unobserved outcome lacks a terminal record. startObserved false means the start was outside the read. ageSeconds is relative to observedAt. error records a failure. errorLevelOutput and log level describe output severity and cannot prove failure. Entries outside executions have no inferred outcome.

Distinguish records excluded after reading from windows with olderUnread or olderErrorsUnread and lost evidence in gapReasons. A complete trace covers just that operation. A missing record, a partial trace or disabled collection cannot prove absence or health. Say what evidence is missing and where to inspect it. Never request secrets or auth bodies.
