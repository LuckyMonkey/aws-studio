import { assignmentGrants, describeCondition, fieldProtections, type AccessGrant, type RowFilterValue, type readClientAccess } from "aws-studio/database/client-access";
import type { Expression, Grant, Name, Rule } from "aws-studio/database/access-syntax";
import { fieldReaderCondition } from "../../shared/database-workbench";

type Parsed = ReturnType<typeof readClientAccess>;
const words = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ");
const audience = (value: string) => ({ owner: "the row’s owner", anyone: "people who can see the row", authenticated: "signed-in users", member: "members of this group" })[value] ?? words(value);
const grantActor = (term: string, owner?: string) => {
  if (term === "owner" && owner) return owner;
  if (["owner", "anyone", "authenticated", "member"].includes(term)) return audience(term);
  return /^[A-Z][A-Z_]*$/.test(term) ? `${words(term)} role holders` : `people with the ${term} permission`;
};
const capitalized = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const destinations = (value: RowFilterValue) => typeof value !== "object" ? String(value) : "in" in value ? value.in.join(" or ") : `any value except ${String(value.not)}`;

/** A readable sentence from the parsed grant, including its stored-state and destination limits. */
export function grantSentence(verb: "read" | "write" | "create" | "update" | "delete", grant: AccessGrant, field = "this field"): string {
  const who = grant.who.map((term) => grantActor(term)).join(" or ") || "no one";
  const action = verb === "write" ? `set ${field}${grant.to === undefined ? "" : ` to ${destinations(grant.to)}`}` : verb === "read" ? `read ${field}` : verb === "create" ? "create rows" : verb === "delete" ? "delete rows" : `edit ${field}`;
  const when = Object.entries(grant.where ?? {}).map(([name, value]) => describeCondition(name, value)).join(" and ");
  return `${capitalized(who)} may ${action}${grant.except?.includes("owner") ? ", excluding the row’s owner" : ""}${when ? ` when ${when}` : ""}.`;
}

/** Describes declared grants, without treating this explanation as an authorization decision. */
export function grantSummary(grants: readonly AccessGrant[] | undefined, fallback: string): string {
  if (!grants?.length) return fallback;
  return grants.map((grant) => {
    // Same words as the rule sentences: a permission keeps its exact name.
    const who = capitalized(grant.who.map((term) => grantActor(term)).join(" or ")) || "No one";
    const when = Object.entries(grant.where ?? {}).map(([name, value]) => describeCondition(name, value)).join(" and ");
    const destination = grant.to === undefined ? "" : `; ${describeCondition("new value", grant.to)}`;
    return `${who}${grant.except?.includes("owner") ? ", excluding the row’s owner" : ""}${when ? ` when ${when}` : ""}${destination}`;
  }).join("; or ");
}

/** The three independent questions developers need answered for a scalar field. */
export function fieldAccessSummary(source: string, parsed: Parsed, model: string, name: string) {
  const declaration = parsed.policy.models[model];
  const field = declaration?.fields[name];
  if (!field || field.relation) return undefined;
  const mode = parsed.settings[model]?.[name];
  const protection = fieldProtections(source).find((entry) => entry.model === model && entry.field === name);
  const readers = grantSummary(field.read ?? declaration.read, "People who can see this row");
  const read = mode === "server-only" ? "Hidden from the API" : field.readIdentity
    ? `${readers} when ${fieldReaderCondition(model, field.readIdentity)}` : readers;
  const readOrigin = mode === "server-only" ? "Field protection" : field.readIdentity ? "Field identity condition and row policy" : field.read ? "Field override" : declaration.read ? "Model read default" : "Row visibility";
  const managed = mode === "server-only" || mode === "read-only" || protection?.reason === "primary-key" || protection?.reason === "clock";
  const createGrants = assignmentGrants(declaration.create, name);
  const updateGrants = assignmentGrants(declaration.update, name);
  const create = managed ? protection?.reason === "primary-key" ? "Generated or set by the server" : "Set by the server" : !declaration.create ? "No client creation grant" : field.write ? `${grantSummary(field.write, "No one")} when creation is also allowed` : grantSummary(createGrants, "No client creation grant");
  const update = managed ? "Clients cannot edit it" : field.link && !field.write ? "Fixed after creation" : grantSummary(field.write ?? updateGrants, "No client edit grant");
  const headline = mode === "server-only" ? "This field stays on the server."
    : managed ? "The server sets this field."
      : field.link && !field.write ? "Set when the row is created, then fixed to its original access group."
        : field.write?.length ? field.write.map((grant) => grantSentence("write", grant, name)).join(" ")
          : updateGrants?.length ? updateGrants.map((grant) => grantSentence("update", grant, name)).join(" ")
            : "Clients cannot edit this field after creation.";
  return {
    read, readOrigin, create, update, headline,
    createOrigin: managed ? "Automatic protection or server-assigned field" : field.write ? "Field write rule + model create rule" : "Model create rule",
    updateOrigin: managed ? "Protected on creation and update" : field.link && !field.write ? "Access link" : field.write ? "Field override" : "Model update default",
  };
}

const names = (items: readonly Name[]) => items.map(({ text }) => text);

function list(items: readonly string[], separator = "and"): string {
  if (items.length < 2) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} ${separator} ${items.at(-1)}`;
}

function accessCondition(node: Expression): string {
  switch (node.kind) {
    case "isMe": return `${node.field.text} matches the signed-in user’s key`;
    case "identity": return `${names(node.field).join(".")} ${node.negated ? "differs from" : "matches"} the signed-in user’s ${node.auth.text === "id" ? "ID" : node.auth.text}`;
    case "state": {
      const field = names(node.field).join(".");
      const values = names(node.values);
      const value = values[0]!;
      if (values.length === 1) return describeCondition(field, node.negated ? { not: value } : value);
      return `${field} is ${node.negated ? "none of" : "one of"} ${list(values, "or")}`;
    }
    case "name": {
      const path = names(node.path);
      const term = path.pop()!;
      if (term === "authenticated") return "the user is signed in";
      const relation = path.join(".");
      if (term === "member") return relation ? `the user is a member through ${relation}` : "the user is a member";
      if (term === "read" && relation) return `the user can read the related ${relation} row`;
      return `the user has ${term}${relation ? ` through ${relation}` : ""}`;
    }
    case "not": {
      const condition = accessCondition(node.of);
      return node.of.kind === "name" && condition.startsWith("the user has ")
        ? condition.replace("the user has ", "the user lacks ")
        : `this condition is false (${condition})`;
    }
    case "or":
    case "and":
      return node.of.map((child) => {
        const text = accessCondition(child);
        return (child.kind === "or" || child.kind === "and") && child.kind !== node.kind ? `(${text})` : text;
      }).join(` ${node.kind} `);
  }
}

function grantAction({ action, columns }: Grant): string {
  const verb = action.text === "update" ? "edit" : action.text === "write" ? "set" : action.text;
  return columns?.length ? `${verb} ${list(names(columns))}` : verb;
}

function flagOutcome(flags: readonly Name[]): string {
  const descriptions: Readonly<Record<string, string>> = {
    readonly: "Clients can’t set this field.",
    serverOnly: "The field stays on the server.",
    protected: "Clients can’t assign or replace this value.",
  };
  return flags.map(({ text }) => descriptions[text]).filter(Boolean).join(" ");
}

/** Explain the authored clause without implying that it is the whole effective policy. */
export function describeAuthoredRule(rule: Rule): string {
  switch (rule.kind) {
    case "flags": return flagOutcome(rule.flags);
    case "allow": {
      const flags = rule.flags?.length ? ` ${flagOutcome(rule.flags)}` : "";
      return `Users can ${list(rule.grants.map(grantAction))} when ${accessCondition(rule.when)}.${flags}`;
    }
    case "deny": return `Users can’t ${list(rule.grants.map(grantAction))} when ${accessCondition(rule.when)}.`;
    case "scope": {
      const outcomes = [];
      if (rule.from) outcomes.push(`Access follows the related ${rule.from.relation.text} row.`);
      if (rule.roles) {
        const { relation, field, actor, filter } = rule.roles;
        const conditions = [];
        if (actor) conditions.push(accessCondition(actor));
        if (filter) conditions.push(describeCondition(filter.field.text, filter.value.text));
        outcomes.push(`Gets the user’s role from ${relation.text}.${field.text}${conditions.length ? ` when ${list(conditions)}` : ""}.`);
      }
      if (rule.only) outcomes.push(`Limits role actions to ${list(names(rule.only.actions)) || "none"}.`);
      return outcomes.join(" ");
    }
    case "fieldGroup": return `Applies to ${list(names(rule.columns))}. ${describeAuthoredRule(rule.rule)}`;
    case "transition": return `Allows a change from ${rule.from === "any" ? "any value" : list(names(rule.from), "or")} to ${list(names(rule.to), "or")} when ${accessCondition(rule.when)}.`;
    case "permission": return rule.roles.length
      ? `Grants ${rule.name.text} to ${list(names(rule.roles))}.`
      : `No role has ${rule.name.text}.`;
    case "command": {
      const when = rule.states.map(({ field, value }) => describeCondition(field.text, value.text));
      return `${rule.name.text} can ${grantAction(rule.grant)} for users with ${rule.who.text}${when.length ? ` when ${list(when)}` : ""}.`;
    }
    case "role": {
      const outcomes = [];
      if (rule.includes.length) outcomes.push(`Inherits grants from ${list(names(rule.includes).map((value) => value.replace(/^\.\.\./, "")))}.`);
      if (rule.holds.length) outcomes.push(`Holds ${list(names(rule.holds))}.`);
      if (rule.flags.length) outcomes.push(flagOutcome(rule.flags));
      return outcomes.join(" ") || "This rule grants no actions or permissions.";
    }
  }
}
