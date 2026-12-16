# Studio browser regression suite

Run from the repository root:

```sh
npm exec --workspace framework-studio -- playwright install chromium firefox webkit
npm --workspace framework-studio run test:browser
```

The suite builds the real production entry and an independent shared-component
gallery, then starts strict-port Vite previews on `127.0.0.1:4592` and `:4593`.
It never starts the Studio application server. Each test has a fresh browser context.
Every API operation, EventSource event and WebSocket connection uses explicit,
sanitized fixtures. Unknown API/external requests fail the test. The metadata in
the test HTML is synthetic and uses the actual shared protocol version.

Chromium checks light and dark themes, screenshots, keyboard interaction, errors,
draft/review boundaries and accessibility. Firefox and WebKit run the seven-route
navigation smoke check. Screenshots are platform-specific; the checked-in originals
were captured with Playwright 1.64.1 Chromium on macOS arm64. Other platforms need
an explicitly reviewed baseline instead of comparing different font rasterizers.
Reference changes require visual review; do not automatically accept them to make
a migration green. A missing baseline fails a normal verification run. The original
references were captured from the protected October 30 working tree before structural
refactoring, reviewed, then compared against the refactored app with no visual diffs.
The November 4 document-page audit refreshed Deploy, Cognito, Domains and WebSockets
desktop references and the Cognito/deployment operational references in both themes
after visual review of the shared column, typography, card and disclosure spacing.
Map, Database, Board and resource-inspector references were preserved.
The November 20 light theme audit refreshed the 17 active Chromium light references
after side-by-side visual review. It also compared the dark views with fresh captures
from the unchanged source to account for earlier drift in the checked-in references.
The December 1 light theme refinement (graphite neutrals, neutral selection, quieter field
rules, neutral elevation) refreshed 11 Chromium light references after side-by-side review:
the Database, Deploy, Cognito, Domains and WebSockets desktop shells, and the six
operations references. Each had passed before the change and differed only in palette. No
dark reference changed: dark captures were compared pixel for pixel with the unchanged
source. Light references that were already failing before that change (map desktop, map
320, shared controls and the map-editing inspectors) were left for their owning work.
The December 1 second pass (deeper canvas, raised segmented thumbs, light-only control and
field depth, the light switch knob, unified amber) refreshed the same 11 Chromium light
references after reviewing each expected, actual and diff image: every change was palette
or shadow, with identical geometry. Each had passed on `c43f9d2` before the change. No dark
reference changed, and the suite's 30 failures on `c43f9d2` (stale dark shell and operations
references after that commit's UI work, stale light map and gallery references, and
behavioural document-style, inspector-styling and narrow-navigation checks) were identical
before and after; none were regenerated.
The browser configuration keeps the Chromium sandbox enabled.
Map captures read the existing camera/viewport diagnostics until they remain stable
for 250ms, covering the application's 180ms aspect-layout debounce. Inspector
references were reviewed and captured again from the same frozen original assets
after this timing correction; no references use migrated output.

Rendered layout assertions cover the 560px/760px navigation transitions, 800px panel
transition, 1100px toolbar transition, named inspector containers around 300px,
360px and 420px, a 380px panel, forced colors, and coarse input with DPR 2. These
are finite acceptance cases, not a claim that every browser/device was exercised.

The second-pass specs also traverse all eleven creation forms, populated Cognito
subsections and six user/group actions, federation branches, retention/reference
reviews, IAM simulation, managed DNS review, frontend/deployment source reviews,
Database subsection/SQL/init dialogs, short-phone resources, and WebSocket
loading/error/manual recovery and message history. They attach screenshots and
geometry receipts for expanded states. Assertions check readable labels and table
columns, keyboard scrolling, pointer input, bounded controls, mobile approval
footers, and dialog transitions. Approval flows stop before applying or publishing.

The light theme's Development color meets normal-text contrast on paper.
The gallery checks the **Modified** sample through the same axe rules as the other
surfaces.

The application serves Barlow, Barlow Semi Condensed and JetBrains Mono from
`public/fonts/`. `assets/fonts/` pins the same Latin font files and their upstream
OFL licenses for frozen baseline comparisons. `STUDIO_BROWSER_BASELINE=1` appends
`legacy-barlow.css` to the fixture stylesheet to fulfill the original app's
Barlow requests. `sources.json` records original URLs and SHA-256 values.
Both the current previews and the frozen baseline load their fonts locally.

Original migration references were captured from commit `69dbe222` before the
Tailwind source changes. The one-off `STUDIO_BROWSER_BASELINE=1` option previews
the frozen original app/gallery under the ignored
`.framework/artifacts/studio-tailwind-baseline/` directory without rebuilding.
Those local artifacts are not required by the normal suite and are not committed.

Layout measurements, fixture request logs, failure screenshots and traces go under
`output/playwright/studio/`. Sources and screenshot references stay under this
directory; generated gallery output is ignored. The root `npm run verify` remains
the offline unit/type/generation gate; run this browser suite separately.

For retention and cleanup, follow the [repository hygiene guide](../../../docs/REPOSITORY-HYGIENE.md).
Raw results, reports, traces, recordings and ad hoc tool captures are disposable after
useful findings are recorded. Tests, fixture data, pinned fonts/licenses and reviewed
`*.spec.ts-snapshots/` PNGs are source material. Keep one concise durable receipt for a
completed investigation instead of committing an entire generated report tree. Close
owned previews before exact-target cleanup, and run cleanup separately from verification
because CDK tests may be walking the repository. The optional frozen Tailwind baseline
is historical input, not an ordinary build cache.
