---
name: network-and-egress
description: Check VPC placement and egress.
---
Find the explicit network ID, workload placement and subnet. Check IPv4 and IPv6 routes separately. Inspect NAT, egress-only internet gateways and gateway or interface endpoints. IPv6 egress cannot establish IPv4 connectivity. Verify the destination protocol, DNS and security group assumptions separately. Each declaration selects its network explicitly. An idle declared VPC may be absent from production.

See the installed framework guide FRAMEWORK.md, Network and database.
