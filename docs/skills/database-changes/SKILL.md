---
name: database-changes
description: Plan schema and access changes.
---
Start at the authored Prisma contract. Identify affected models, relations, access directives, reader/writer paths and workloads with database grants. Follow generated artifacts through repositories and API consumers. Preserve existing policy decisions and bind enforcement in application code. Review SQL offline and distinguish planning, generation and applying migrations. A deploy does not by itself verify the schema. Flag destructive changes and require target-specific approval.

See the installed framework guide DATABASE.md, PRISMA-ACCESS.md and DATA-FEATURES.md.
