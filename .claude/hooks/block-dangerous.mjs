#!/usr/bin/env node
// PreToolUse hook for Bash. Blocks commands an agent must never run, whatever
// its prompt says. Exit 2 = block; stderr is shown to the model.
import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(0, "utf8"));
const command = String(input?.tool_input?.command ?? "");

const rules = [
  [/\bgit\s+push\b[^;&|]*\b(main|master)\b/, "pushing to main"],
  [/\bgit\s+push\b[^;&|]*(\s--force\b|\s-f\b|\s--force-with-lease\b)/, "force-pushing"],
  [/\bgit\s+push\b[^;&|]*\s--delete\b/, "deleting remote branches"],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/, "discarding work with reset --hard / clean -f"],
  [/\bgit\s+(checkout|switch)\s+(main|master)\b/, "switching to main"],
  [/\bgh\s+pr\s+merge\b/, "merging PRs (a human merges)"],
  [/\bgh\s+pr\s+review\b[^;&|]*--approve\b/, "approving PRs (a human approves)"],
  [/\bgh\s+(secret|variable|repo\s+(edit|delete))\b/, "changing repo settings or secrets"],
  [/\brm\s+-[a-z]*r[a-z]*f?\s+(\/|~|\$HOME|\.\s*$|\.\.)/, "recursive delete outside the project"],
  [/\b(vercel|vc)\s+(deploy\b[^;&|]*--prod|promote|rollback|env\s+(add|rm|pull))/, "production deploys or Vercel env changes"],
  [/\b(drizzle-kit\s+push|npm\s+run\s+(db:push|db:migrate|build)\b)/, "running migrations against a real database"],
  [/\bnpm\s+(publish|install\s+-g)\b/, "publishing or global installs"],
  [/(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b/, "piping downloads into a shell"],
  [/\.env(\.[\w.]+)?\b|\.secrets\b/, "reading env files or secrets"],
];

/**
 * `gh api` reaches the whole GitHub REST API, settings and secrets included.
 * Agents may use it only for pull request work (open, update, comment, read
 * reviews and CI) and search, as the GitHub tools that did this are gone.
 * Merging and approving stay with a person, as with `gh pr`.
 */
const GH_API_ALLOWED = [
  /^search\/(code|issues|commits|repositories|users)\b/,
  /^repos\/[^/]+\/[^/]+\/pulls(\/\d+(\/(comments|reviews|requested_reviewers|files|commits|ccr)(\/.*)?)?)?$/,
  /^repos\/[^/]+\/[^/]+\/pulls\/comments\/\d+(\/replies)?$/,
  /^repos\/[^/]+\/[^/]+\/issues\/\d+\/(comments|labels)$/,
  /^repos\/[^/]+\/[^/]+\/issues\/comments\/\d+$/,
  /^repos\/[^/]+\/[^/]+\/commits\/[^/]+\/(check-runs|status)$/,
  /^repos\/[^/]+\/[^/]+\/check-runs\/\d+(\/annotations)?$/,
  /^repos\/[^/]+\/[^/]+\/actions\/(runs|jobs)(\/\d+(\/(logs|jobs|rerun|rerun-failed-jobs))?)?$/,
];

/** Why a `gh api` call is refused, or null when it is pull request work. */
export function ghApiProblem(args) {
  const tokens = args.trim().split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, ""));
  if (tokens.some((t, i) => /^(-X|--method)$/.test(tokens[i - 1] ?? "") && /^delete$/i.test(t)) || /--method=delete\b|-XDELETE\b/i.test(args)) {
    return "deleting through the GitHub API";
  }
  if (/\bevent=?\s*["']?APPROVE\b/i.test(args) || /"event"\s*:\s*"APPROVE"/i.test(args)) {
    return "approving PRs (a human approves)";
  }
  const path = tokens.find((t) => /^\/?(repos|search|orgs|user|users|graphql|enterprises|gists|teams)\b/.test(t));
  if (!path) return "calling the GitHub API without a path it can check";
  const endpoint = path.replace(/^\//, "").split("?")[0];
  if (/\/merges?$|auto_merge|\/(secrets|variables|keys|hooks|collaborators|branches\/[^/]+\/protection)\b/.test(endpoint)) {
    return "merging PRs or changing repo settings or secrets";
  }
  return GH_API_ALLOWED.some((p) => p.test(endpoint))
    ? null
    : `the GitHub API outside pull requests and search (${endpoint})`;
}

for (const [pattern, what] of rules) {
  if (pattern.test(command)) {
    process.stderr.write(`Blocked by .claude/hooks/block-dangerous.mjs: ${what} is not allowed for agents. Find another way or stop and explain.\n`);
    process.exit(2);
  }
}

for (const match of command.matchAll(/\bgh\s+api\b([^;&|]*)/g)) {
  const problem = ghApiProblem(match[1]);
  if (problem) {
    process.stderr.write(`Blocked by .claude/hooks/block-dangerous.mjs: ${problem} is not allowed for agents. Find another way or stop and explain.\n`);
    process.exit(2);
  }
}
