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
  /^search\/(code|issues|commits|repositories|users)$/,
  /^repos\/[^/]+\/[^/]+\/pulls(\/\d+(\/(comments|reviews|requested_reviewers|files|commits|ccr)(\/.*)?)?)?$/,
  /^repos\/[^/]+\/[^/]+\/pulls\/comments\/\d+(\/replies)?$/,
  /^repos\/[^/]+\/[^/]+\/issues\/\d+\/(comments|labels)$/,
  /^repos\/[^/]+\/[^/]+\/issues\/comments\/\d+$/,
  /^repos\/[^/]+\/[^/]+\/commits\/[^/]+\/(check-runs|status)$/,
  /^repos\/[^/]+\/[^/]+\/check-runs\/\d+(\/annotations)?$/,
  /^repos\/[^/]+\/[^/]+\/actions\/(runs|jobs)(\/\d+(\/(logs|jobs|rerun|rerun-failed-jobs))?)?$/,
];

/**
 * Split arguments as a shell would: quotes and backslashes. Null when a quote
 * is left open. The hook sees the command before the shell expands it, so each
 * word also says whether the shell would change it: `bare` for an expansion or
 * glob outside quotes, which can also split into more words, and `quoted` for
 * `$` or a backtick inside double quotes.
 */
function shellWords(text) {
  const words = [];
  let word = null;
  let quote = null;
  const start = () => (word ??= { text: "", bare: false, quoted: false });
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word.text += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < text.length) word.text += text[++i];
      else {
        if (ch === "$" || ch === "`") word.quoted = true;
        word.text += ch;
      }
    } else if (/\s/.test(ch)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      start();
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "\\" && i + 1 < text.length) word.text += text[++i];
      else {
        if (/[$`*?[\]{}~]/.test(ch)) word.bare = true;
        word.text += ch;
      }
    }
  }
  if (quote) return null;
  if (word !== null) words.push(word);
  return words;
}

/** The only GraphQL mutations agents may send: resolving a review thread, or reopening one. */
const GRAPHQL_MUTATIONS = new Set(["resolveReviewThread", "unresolveReviewThread"]);

/**
 * A GraphQL document with its comments removed and each string replaced by a
 * plain value, so braces and words inside them can't change what the check
 * sees. One pass from left to right, as GraphQL reads it: a `"""` inside a
 * comment is part of the comment, and a `#` inside a string is part of the
 * string. Null for a string left open.
 */
function graphqlSkeleton(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    if (source[i] === "#") {
      // A comment runs to the end of the line.
      while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;
    } else if (source.startsWith('"""', i)) {
      // A block string ends at the next """ that isn't escaped as \""".
      let j = i + 3;
      for (;;) {
        if (j >= source.length) return null;
        if (source.startsWith('\\"""', j)) j += 4;
        else if (source.startsWith('"""', j)) break;
        else j++;
      }
      out += " 0 ";
      i = j + 3;
    } else if (source[i] === '"') {
      // A string ends at the next unescaped quote, on the same line.
      let j = i + 1;
      for (;;) {
        if (j >= source.length || source[j] === "\n" || source[j] === "\r") return null;
        if (source[j] === "\\") j += 2;
        else if (source[j] === '"') break;
        else j++;
      }
      out += " 0 ";
      i = j + 1;
    } else {
      out += source[i];
      i++;
    }
  }
  return out;
}

/**
 * Why a `gh api graphql` call is refused, or null. Reads are allowed. A
 * document with a mutation may name only GRAPHQL_MUTATIONS at its top level,
 * so merging, approving or changing settings stay refused. The document must
 * be one literal `query` field, so the hook sees exactly what is sent. It
 * fails closed: a fragment spread, unbalanced braces or anything it can't
 * read at the top level is refused.
 */
function graphqlProblem(fields) {
  const queries = fields.filter((f) => f.name === "query");
  if (queries.length !== 1) return "calling the GitHub GraphQL API without exactly one query it can check";
  const [query] = queries;
  if (query.expands || (query.typed && query.value.startsWith("@"))) {
    return "calling the GitHub GraphQL API with a query the hook can't see";
  }
  const text = graphqlSkeleton(query.value);
  if (text === null) return "calling the GitHub GraphQL API with a string the hook can't read";
  if (/\bsubscription\b/.test(text)) return "GitHub GraphQL subscriptions";
  if (!/\bmutation\b/.test(text)) return null;
  // Every field at the top of every operation and fragment must be an allowed mutation.
  let braces = 0;
  let parens = 0;
  const tokens = text.match(/\.\.\.|[A-Za-z_]\w*|[{}():]/g) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "{") braces++;
    else if (token === "}") braces--;
    else if (token === "(") parens++;
    else if (token === ")") parens--;
    else if (braces === 1 && parens === 0) {
      if (token === "...") return "a GitHub GraphQL mutation with a fragment the hook can't check";
      if (token === ":") continue;
      // `alias: field`: the field is the word after the colon.
      if (tokens[i + 1] === ":") continue;
      if (!GRAPHQL_MUTATIONS.has(token)) {
        return `the GitHub GraphQL API beyond reading and resolving review threads (${token})`;
      }
    }
    if (braces < 0 || parens < 0) return "calling the GitHub GraphQL API with braces the hook can't follow";
  }
  if (braces !== 0 || parens !== 0) return "calling the GitHub GraphQL API with braces the hook can't follow";
  return null;
}

// `gh api` flags that take a value, so the value isn't mistaken for the endpoint.
const LONG_VALUE_FLAGS = new Set(["--raw-field", "--field", "--header", "--method", "--input", "--jq", "--template", "--cache", "--preview", "--hostname"]);
const SHORT_VALUE_FLAGS = { f: "--raw-field", F: "--field", H: "--header", X: "--method", q: "--jq", t: "--template", p: "--preview" };
// Flags that take no value. Any other flag, or flag form, is refused rather than guessed at.
const NO_VALUE_FLAGS = new Set(["--paginate", "--slurp", "-i", "--include", "--silent", "--verbose"]);

/**
 * Why a `gh api` call is refused, or null when it is pull request work. The
 * arguments are parsed, so a path inside a quoted body can't stand in for the
 * real endpoint, and exactly one endpoint must be given. It fails closed: a
 * flag or form it doesn't parse is refused.
 */
export function ghApiProblem(args) {
  const parsed = shellWords(args);
  if (!parsed) return "calling the GitHub API with a quote left open";
  // An expansion or glob outside quotes could become any endpoint, flag or extra word.
  if (parsed.some((w) => w.bare)) return "calling the GitHub API with words the shell would expand";
  const words = parsed.map((w) => w.text);
  const expands = (i) => parsed[i].quoted;
  const EXPANDED = "calling the GitHub API with an endpoint, method or review event the shell would expand";
  const positional = [];
  const fields = [];
  let method = null;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const at = i;
    if (/^\d*[<>]/.test(w)) {
      // A redirection such as 2>/dev/null, or 2> followed by its file.
      if (/^\d*[<>]+&?$/.test(w)) i++;
      continue;
    }
    if (!w.startsWith("-")) {
      if (expands(i)) return EXPANDED;
      positional.push(w);
      continue;
    }
    if (NO_VALUE_FLAGS.has(w)) continue;
    let flag;
    let value;
    if (w.startsWith("--")) {
      const eq = w.indexOf("=");
      flag = eq < 0 ? w : w.slice(0, eq);
      if (!LONG_VALUE_FLAGS.has(flag)) return `calling the GitHub API with a flag the hook doesn't know (${w})`;
      value = eq < 0 ? (words[++i] ?? null) : w.slice(eq + 1);
    } else {
      // A short flag, with its value attached (-fevent=COMMENT, -XPOST) or as the next word.
      flag = SHORT_VALUE_FLAGS[w[1]];
      if (!flag) return `calling the GitHub API with a flag the hook doesn't know (${w})`;
      value = w.length > 2 ? w.slice(2) : (words[++i] ?? null);
    }
    if (value === null) return "calling the GitHub API with a flag missing its value";
    // The value is in the flag's own word, or in the next one.
    const valueExpands = expands(i) || expands(at);
    if (flag === "--input") return "sending a request body from a file the hook can't check";
    if (flag === "--method") {
      if (valueExpands) return EXPANDED;
      method = value.toUpperCase();
    }
    if (flag === "--raw-field" || flag === "--field") {
      const eq = value.indexOf("=");
      const name = (eq < 0 ? value : value.slice(0, eq)).trim();
      // A body may quote "$(cat notes.md)", but a field name or review event must be literal.
      if (valueExpands && (/[$`]/.test(name) || name === "event")) return EXPANDED;
      fields.push({ name, value: eq < 0 ? "" : value.slice(eq + 1), typed: flag === "--field", expands: valueExpands });
    }
  }
  if (positional.length !== 1) return "calling the GitHub API without exactly one endpoint it can check";
  const endpoint = positional[0].replace(/^\//, "").split("?")[0];

  // A path that climbs out of an allowed prefix, or hides characters, is never pull request work.
  if (/(^|\/)\.\.?(\/|$)|%|\\/.test(endpoint)) return "calling the GitHub API with a path it can't check";
  if (method === "DELETE") return "deleting through the GitHub API";
  if (endpoint === "graphql") return graphqlProblem(fields);
  if (fields.some((f) => f.name === "event" && /^approve$/i.test(f.value))) return "approving PRs (a human approves)";
  if (/\/merges?$|auto_merge|\/(secrets|variables|keys|hooks|collaborators|branches\/[^/]+\/protection)\b/.test(endpoint)) {
    return "merging PRs or changing repo settings or secrets";
  }
  // A review that writes anything must say, in the command itself, that it only comments or asks for changes.
  const writes = fields.length > 0 || (method !== null && method !== "GET");
  if (/\/pulls\/\d+\/reviews\b/.test(endpoint) && writes) {
    const event = fields.find((f) => f.name === "event");
    if (!event || (event.typed && event.value.startsWith("@")) || !/^(COMMENT|REQUEST_CHANGES)$/.test(event.value)) {
      return "writing a PR review that isn't plainly a comment or a request for changes";
    }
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

/** The arguments after a `gh api`, up to the first `;`, `&`, `|` or line break outside quotes. */
function argsAfter(text, start) {
  let quote = null;
  let i = start;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"') i++;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "\\") i++;
    else if (/[;&|\n]/.test(ch)) break;
  }
  return text.slice(start, i);
}

for (const match of command.matchAll(/\bgh\s+api\b/g)) {
  const problem = ghApiProblem(argsAfter(command, match.index + match[0].length));
  if (problem) {
    process.stderr.write(`Blocked by .claude/hooks/block-dangerous.mjs: ${problem} is not allowed for agents. Find another way or stop and explain.\n`);
    process.exit(2);
  }
}
