/**
 * Personal-agent action policy. A host reads `policy.json` from the personal
 * directory and hands the parsed document to AgentManager; the core evaluates
 * it before a personal conversation spawns or delegates to a child agent.
 */

export type PolicyDecision = "allow" | "ask" | "deny";

export interface PolicyRule {
  /** Tool/action name (`delegate_to_workspace`, `create_agent`, ...); omitted or "*" matches any. */
  action?: string | string[];
  /** Exact working directory the child will use. */
  cwd?: string;
  /** Working directory prefix matched on a path boundary. */
  cwdPrefix?: string;
  /** Provider kind; omitted or "*" matches any. */
  provider?: string;
  decision: PolicyDecision;
  note?: string;
}

export interface PolicyDocument {
  /** Decision when no rule matches. Defaults to "ask" when a policy exists. */
  default?: PolicyDecision;
  rules?: PolicyRule[];
}

export interface PolicyCheck {
  action: string;
  cwd?: string;
  provider?: string;
}

export interface PolicyVerdict {
  decision: PolicyDecision;
  /** `rules[<index>]`, `default`, or `no-policy`. */
  rule: string;
  note?: string;
}

export interface PolicyAuditEntry {
  timestamp: string;
  action: string;
  decision: PolicyDecision;
  rule: string;
  note?: string;
  /** Target of the action, e.g. the remote connection/session or file path. */
  detail?: string;
  cwd?: string;
  provider?: string;
  callerId?: string;
  callerAgentId?: string;
  childId?: string;
  approvedBy?: "policy" | "user";
  outcome: "allowed" | "denied" | "canceled" | "error";
}

/** Thrown when policy or the reader blocks a delegated action. */
export class PolicyDeniedError extends Error {
  readonly rule: string;
  readonly decision: PolicyDecision;

  constructor(message: string, rule: string, decision: PolicyDecision = "deny") {
    super(message);
    this.name = "PolicyDeniedError";
    this.rule = rule;
    this.decision = decision;
  }
}

const DECISIONS = new Set<PolicyDecision>(["allow", "ask", "deny"]);

function isDecision(value: unknown): value is PolicyDecision {
  return typeof value === "string" && DECISIONS.has(value as PolicyDecision);
}

function normalizeCwd(value: string): string {
  const trimmed = value.trim().replace(/\\/g, "/");
  if (trimmed.length <= 1) return trimmed;
  return trimmed.replace(/\/+$/, "");
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string.`);
  return value.trim();
}

/** Validate a parsed policy document. Throws on malformed input. */
export function parsePolicyDocument(value: unknown): PolicyDocument {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Policy must be a JSON object.");
  }
  const raw = value as Record<string, unknown>;
  const document: PolicyDocument = {};
  if (raw.default !== undefined) {
    if (!isDecision(raw.default)) throw new Error('Policy "default" must be "allow", "ask" or "deny".');
    document.default = raw.default;
  }
  if (raw.rules !== undefined) {
    if (!Array.isArray(raw.rules)) throw new Error('Policy "rules" must be an array.');
    document.rules = raw.rules.map((entry, index) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new Error(`Policy rule ${index} must be an object.`);
      }
      const rawRule = entry as Record<string, unknown>;
      if (!isDecision(rawRule.decision)) {
        throw new Error(`Policy rule ${index} needs a decision of "allow", "ask" or "deny".`);
      }
      let action: string | string[] | undefined;
      if (Array.isArray(rawRule.action)) {
        const items = rawRule.action
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim());
        if (items.length === 0) throw new Error(`Policy rule ${index} has an empty "action" list.`);
        action = items;
      } else if (rawRule.action !== undefined) {
        action = optionalString(rawRule.action, `Policy rule ${index} "action"`);
      }
      const rule: PolicyRule = {
        decision: rawRule.decision,
        ...(action !== undefined ? { action } : {}),
        ...(rawRule.cwd !== undefined ? { cwd: normalizeCwd(optionalString(rawRule.cwd, `Policy rule ${index} "cwd"`)!) } : {}),
        ...(rawRule.cwdPrefix !== undefined
          ? { cwdPrefix: normalizeCwd(optionalString(rawRule.cwdPrefix, `Policy rule ${index} "cwdPrefix"`)!) }
          : {}),
        ...(rawRule.provider !== undefined ? { provider: optionalString(rawRule.provider, `Policy rule ${index} "provider"`) } : {}),
        ...(rawRule.note !== undefined ? { note: optionalString(rawRule.note, `Policy rule ${index} "note"`) } : {}),
      };
      return rule;
    });
  }
  return document;
}

function matchesAction(rule: PolicyRule, action: string): boolean {
  if (rule.action === undefined) return true;
  if (typeof rule.action === "string") return rule.action === "*" || rule.action === action;
  return rule.action.includes("*") || rule.action.includes(action);
}

function matchesProvider(rule: PolicyRule, provider: string | undefined): boolean {
  if (rule.provider === undefined || rule.provider === "*") return true;
  return rule.provider === provider;
}

function insidePrefix(cwd: string, prefix: string): boolean {
  if (prefix === "/") return cwd.startsWith("/");
  return cwd === prefix || cwd.startsWith(`${prefix}/`);
}

function matchesCwd(rule: PolicyRule, cwd: string | undefined): boolean {
  if (rule.cwd !== undefined) {
    if (!cwd || normalizeCwd(cwd) !== rule.cwd) return false;
  }
  if (rule.cwdPrefix !== undefined) {
    if (!cwd || !insidePrefix(normalizeCwd(cwd), rule.cwdPrefix)) return false;
  }
  return true;
}

/**
 * Pick the first matching rule, falling back to the document's default.
 * No policy document means actions stay allowed, matching hosts that have not
 * opted into policy files yet.
 */
export function evaluatePolicy(document: PolicyDocument | null | undefined, check: PolicyCheck): PolicyVerdict {
  if (!document) return { decision: "allow", rule: "no-policy" };
  const rules = document.rules ?? [];
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index]!;
    if (!matchesAction(rule, check.action)) continue;
    if (!matchesProvider(rule, check.provider)) continue;
    if (!matchesCwd(rule, check.cwd)) continue;
    return {
      decision: rule.decision,
      rule: `rules[${index}]`,
      ...(rule.note ? { note: rule.note } : {}),
    };
  }
  return {
    decision: document.default ?? "ask",
    rule: "default",
  };
}
