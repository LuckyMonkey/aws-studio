# Database workbench

Open **Database** at `/database` to edit the authored Prisma schema. Studio loads
the source alongside the project snapshot. Database has no child routes or
secondary navigation. Configure managed PostgreSQL and its production retention
policy from the Application database inspector on the map.

The editor reads saved source, validates, formats, reviews and saves it.
GraphQL checks migration coverage separately through its read-only API.
Use the project’s migration tooling for storage changes.

## Authoring and navigation

**Open in editor** sits in the Prisma source pane header. Source gets the full workspace
on first open. Choose a model or enum with **Jump to**, or open the diagram layout.
The Prisma header owns saved/draft and validation status, with formatting, validation
and source review in its action row. Discard appears when the draft has changes. Editing
a rule in a popup or in the source uses the same draft and undo history.
Source, split and diagram controls share one fullscreen button in the diagram header;
they move to the source header in source-only mode. Fullscreen expands the current layout;
Escape or **Exit fullscreen** restores the previous layout and keyboard focus.
The workbench keeps the 16px workspace gutter on every side, in fullscreen too, where it
paints the paper background so the browser's black fullscreen backdrop never shows.
Tailwind 4 has no `fullscreen:` variant, so
style the fullscreen element with `[&:fullscreen]:` and its descendants with
`group-[:fullscreen]/workbench:`.
Diagram-only mode keeps source status, validation and review in the diagram panel.
Fullscreen keeps source review, validation and layout controls available
without resetting text, undo, diagram zoom or selection. It requires browser fullscreen
support. **Modified draft** in the pane header identifies unsaved changes without adding
content below the editor. Source review retains the saving and migration guidance;
history and database inspection live in their own tabs.
Source and diagram use matching, fixed-height status bars. The diagram footer keeps
counts and **Focus selection** beside **Schema details**, which opens selection metadata,
keys, relationships, enums and capability notes without resizing either pane. Escape or
the close control dismisses those details and returns focus to the trigger.

Drag the separator, or focus it and use
Left/Right; Home/End select the supported width limits. Diagram search, focus, zoom and
fit remain independent from the source proposal. Tables form foreign-key relationship
neighborhoods, labeled by their central model, with variable-height cards packed to the
available canvas shape. These groups are computed navigation aids, not authored domains.
The diagram opens fitted at **100%**, meaning the complete schema rather than native
CSS scale. The percentage button, **Fit schema** and **0** restore that overview, including
schemas too large for the former minimum scale. A fitted overview follows pane/window
resizing; manual pan and zoom remain under the reader's control.
Selecting a field or relationship locates
its Prisma range; moving the editor cursor identifies its model, column or relation.
Drag or scroll anywhere in the diagram to pan, including when all tables already fit.
Arrow keys pan the focused canvas; +/− zoom and 0 fits the whole schema. Trackpad pinch or
Ctrl/Cmd+scroll zooms around the pointer. **Focus selection** centers the selected table,
dims other tables and keeps direct relationships more prominent; selecting another table
follows it. If nothing is selected, focus waits for a selection. Framing leaves
space around the table for the available viewport. Pan and zoom remain available while focus is enabled. **Schema details**
includes these navigation instructions.
The diagram distinguishes logical model/field names from mapped PostgreSQL tables/columns
and displays keys, indexes, nullability, defaults and referential actions.

CodeMirror provides text selection, indentation, undo/redo, search/replace, multiple
selections, bracket matching, folding and a theme using Studio's light/dark colors.
Selection backgrounds belong to the scoped CSS adapter, so a mounted draft receives
contrast fixes without replacing the editor extension or losing undo history.
Ctrl/Cmd+F uses the browser’s Find command. Ctrl/Cmd+H opens editor find and replace,
Ctrl/Cmd+S opens source review,
Shift+Alt+F formats, and F12 navigates a local definition. Tab indents; Escape then Tab
leaves the editor. Completion and contextual help provide syntax and local-name
suggestions. They are not a semantic language server: cross-project references, semantic
completion and safe rename are unavailable. Use **Open in editor** for those workflows.

Validation is debounced and cancellable, and uses Prisma's configured interpreter on the
exact draft. Diagnostics carry codes and UTF-16 source ranges; selecting a diagnostic
locates it. Formatting uses the installed Prisma formatter and is one editor undo action.
Validation and formatting neither write source nor emit artifacts nor query a database.

Temporarily invalid source remains editable with its selection and undo history intact.
The last valid diagram stays visible with an explicit retained-schema notice; it cannot
be mistaken for the current draft or used for current-source navigation. Valid constructs
outside the diagram's projection remain in source with capability explanations. Source is
never regenerated from a lossy diagram representation.

The GraphQL workspace reuses this same PSL parser pass for a separate logical review
projection. It includes relation back-references and referenced enums while excluding
indexes and physical mappings; this does not change diagram projection or database
validation. Unsupported review syntax remains Unknown on the contract chain. Emitted
artifact freshness remains the independent Database evidence described below.

**Review source changes** validates and presents the complete before/after source.
**Save schema** writes only that reviewed Prisma file after rechecking source and config
revisions and validation. Comments, mappings and unsupported constructs are ordinary
editor text. An external edit preserves the draft and offers loading saved source or
reviewing the draft against the latest baseline. Navigation and browser exit protect
unsaved text. Discard, source undo and database rollback have different effects: editor
undo can recover text during the session; no database rollback is implied.

## Access

Access Graph authoring is optional. For schemas without Access Graph policy, model
headers stay plain. Open the Access inspector to see **No Access Graph policy declared**.
Application resolvers and repositories own API exposure and authorization for those schemas.

**Interactive** shows valid access directives as badges. Model and enum rules stack
above the declaration, and field badges appear inline. A role value's own settings
(`protected`, `...LOWER`) appear as quiet annotations, aligned in one column after the
enum's widest value. Put the caret inside a rule's source, or directly after its badge
(End on its line), to show and edit the authored text; moving away folds it again. Switch to
**Comments** to edit the highlighted authorization syntax directly. Click a badge or
press Ctrl/Cmd+. in **Interactive** to open an access popup. It opens beside the
badge or caret. On short screens, scroll inside the popup to reach more details.
Existing rules show their effect first. Choose **Configure access** to edit and
**Apply to draft** to stage a validated rule. The result shows the applied rule and
offers **Undo** inside the popup while that draft is current. Undo and Redo use the
shared editor history. If the target has one authored rule, **Add a rule** opens
the **New rule** form and **Edit existing rule** returns to the existing rule. For targets
with multiple rules, choose from the **Rule** list. Choose **Remove rule**, then
**Remove from draft** to stage a removal, or **Keep rule** to return to editing.
Put the caret at the end of an eligible
declaration without a trailing comment to reach **+ Access** after the draft passes
validation. Source links open the underlying rule for editing.

Click **Role permissions** beside a role enum to open its popup, or enable **Inline matrix**
on its declaration to replace the stacked permission badges with the table. Inline, the
table is those rows' rendered form: one code line per permission, in the rows' role tint,
with the source's exact role names; it scrolls inside its block on narrow panes. Each
enum-level row, ability or CRUD action, links to its holder list. Toggling a cell stages an undoable edit to one role.
Clearing its last holder leaves the permission in the draft as `[]`. Faint checks show
grants inherited through role inclusions.

Both presentations mark what changed since the last saved schema. Toggles and hand edits
count alike. Added access is a green ✓ or ↳ in a box. Removed access keeps the lost ✓ or ↳
in red with a diagonal through its box. A solid border is the cell whose own grant changed.
A dashed border is a cell that changed through a role it includes. A dotted neutral border is
the same access now held directly or through a role. Each changed cell's name states the change, for
example "MANAGER delete: removed since saved, was a direct grant". A saved row whose last grant
is removed stays in place with its name struck, so the grant can be toggled back. A new row or role shows a
green "+" before its name. A role deleted from the enum is named in a note with what it held,
and an enum that is new since saved shows one note and no marks. The **Since saved** legend
appears only while a cell is marked. Marks clear when the draft returns to the saved bytes.
With no saved schema, or one that does not parse, the matrix shows no marks. Marks are not
shown on the stacked badges while **Inline matrix** is off. **Jump to** keeps the caret on the declaration
and scrolls its leading comments and rules into view. A field's read and write details link to its individual directive
or the shared model-level `fields(…)` rule. GraphQL table registrations appear at the model
level when the saved inventory and generated schema agree. Studio recognizes the starter's
`builder.objectRef(...).implement({ access: { model } })` with literal type and model names
and the older `tableObject` registration. The inspector reports the registered type.
Verify request-time enforcement through the bound application API.

**Preview with sample data** uses the authorization engine and synthesized rows to explain
policy decisions. The diagram shows relationships and access edges from the compiled policy.
Syntax colours, scope rails, hover, completion and F12 help navigate the source. Use
Ctrl/Cmd+Alt+F for editor Find. Ctrl/Cmd+F remains available to the browser.
**Review source changes** reports the policy impact before **Save schema** applies the draft.

See [Prisma access](../PRISMA-ACCESS.md) for the directive grammar, generated policy, and
runtime boundaries.

## Prisma access controls

**Access** opens the compiled policy for the current Prisma declaration. The inspector
links scopes, grouped or individual field rules, and named permissions to authored source.
Role edits stage validated changes in the same draft. Policy review reports effective
changes even when storage is identical. See [Access](#access) for the controls and
[Prisma access](../PRISMA-ACCESS.md) for the policy grammar and enforcement.
