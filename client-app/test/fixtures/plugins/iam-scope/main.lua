-- IAM scope: wildcard actions and resources, wherever Studio shows access.
-- Ported from the fridge-enhanced iam.lua; pure Lua, no sources.

local M = {}

local function wildcards(list)
  local found = {}
  for _, value in ipairs(list or {}) do
    if type(value) == "string" and studio.wildcard(value) then found[#found + 1] = value end
  end
  return found
end

local function severity(actions, resources)
  for _, action in ipairs(actions) do
    if action == "*" or action:match(":%*$") then return "warning" end
  end
  if #resources > 0 or #actions > 0 then return "info" end
  return nil
end

-- Studio's identity policy editor sends statements: { {actions = {...}, resources = {...}, subject = "..."} }
function M.iam_analyze(ctx, input)
  local findings = {}
  for _, statement in ipairs(input.statements or {}) do
    local actions = wildcards(statement.actions)
    local resources = wildcards(statement.resources)
    local level = severity(actions, resources)
    if level then
      findings[#findings + 1] = {
        severity = level,
        message = (statement.subject or "This statement") .. " uses wildcards: " ..
          table.concat(actions, ", ") .. ((#actions > 0 and #resources > 0) and "; " or "") .. table.concat(resources, ", "),
        actions = actions,
        resources = resources,
      }
    end
  end
  return findings
end

-- In the inspector, a source workload's declared access is checked the same way.
function M.inspector(ctx, input)
  local entity = input.entity
  if not entity or not entity.access or #entity.access == 0 then return {} end
  local statements = {}
  for _, access in ipairs(entity.access) do
    statements[#statements + 1] = { subject = entity.title, actions = access.actions, resources = access.resources }
  end
  local findings = M.iam_analyze(ctx, { statements = statements })
  if #findings == 0 then return {} end
  local blocks = {}
  for _, finding in ipairs(findings) do
    blocks[#blocks + 1] = { type = "text", text = finding.message, tone = finding.severity == "warning" and "warn" or "info" }
  end
  blocks[#blocks + 1] = { type = "text", text = "Wildcards grant more than the workload may need. Narrow them where you can.", tone = "neutral" }
  return { { title = "IAM scope", blocks = blocks } }
end

return M
