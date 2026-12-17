/** Facts checked against the pinned public Task Board. The reference answers exercise
 * the scorer offline. They never appear in a provider prompt. Review qualifiers manually. */
type Row = Record<string, unknown>;
type Query = {
  tool: "describe" | "search" | "connections" | "network";
  args: object;
  matches: (row: Row) => boolean;
  matchesWorkload?: (row: Row) => boolean;
};
interface Question {
  question: string;
  answer: RegExp;
  reference: string;
  lookup: boolean;
  evidence: RegExp | Query;
}
export const questions: Question[] = [];
function add(question: string, answer: RegExp, reference: string, evidence: RegExp | Query = answer) {
  questions.push({ question, answer, reference, evidence, lookup: !(evidence instanceof RegExp) });
}

const record = (value: unknown): value is Row =>
  !!value && typeof value === "object" && !Array.isArray(value);
function workload(id: string, field: string, expected: string | number): Query {
  return {
    tool: "describe",
    args: { ids: [id] },
    matches: (row) =>
      row.id === id &&
      (field === "constructId"
        ? row.constructId === expected
        : record(row.compute) && row.compute[field] === expected),
  };
}
function route(id: string, expected: string, field = "target"): Query {
  return {
    tool: "describe",
    args: { ids: [id] },
    // The packed capture already pairs the exact public path with its handler.
    // Credit that evidence even though this question requires a lookup on the slim prompt.
    matchesWorkload: (row) =>
      field === "target" &&
      row.id === expected &&
      row.name === id.split(":")[2] &&
      row.role === (id.startsWith("route:ws:") ? "webSocket" : "http"),
    matches(row) {
      // Both the routes tool and describe of a route carry the same canonical route ID.
      const route = record(row.route) ? row.route : row;
      return route.id === id && route[field] === expected;
    },
  };
}

const signIn = "lambda:sign-in",
  signOut = "lambda:sign-out",
  callback = "lambda:oauth-callback";
add(
  "How many workloads does this project declare? Give only the number.",
  /^\D*31\D*$/,
  "31",
  /"workloads":31\b/,
);
add(
  "What is the sign-in Lambda memory allocation in MiB?",
  /\b128\b/,
  "128 MiB",
  workload(signIn, "memoryMiB", 128),
);
add("Name the application.", /task.board/i, "task-board");
add("How many routes are there?", /\b19\b/, "19", /"routes":19\b/);
add("How many resources are in this model?", /\b125\b/, "125", /"resources":125\b/);
add("Which source mode is selected?", /dev(elopment)?\b/i, "dev", /"mode":"dev"/);
add("Which database toolkit does the README mention?", /Prisma/i, "Prisma");
add("Which frontend library is in the README?", /React/i, "React");
add("Name the workload ID for GraphQL.", /lambda:graphql-api/, "lambda:graphql-api");
add("Give the canonical ID of the sign-out Lambda.", /lambda:sign-out/, signOut);
add("Name the workload ID for the example agent.", /agent:example-agent/, "agent:example-agent");
add(
  "What is the workflow workload ID?",
  /workflow:invocation-test-workflow/,
  "workflow:invocation-test-workflow",
);
add("What is the database migration task ID?", /task:db-migrate/, "task:db-migrate");
add("Name the Python example Lambda ID.", /lambda:python-example/, "lambda:python-example");
add(
  "Which two math Lambda IDs contain numbers? Give add then multiply.",
  /add-numbers[\s\S]+multiply-numbers/,
  "lambda:add-numbers and lambda:multiply-numbers",
);
add(
  "How many seconds before the sign-in Lambda times out?",
  /\b10\b/,
  "10",
  workload(signIn, "timeoutSeconds", 10),
);
add(
  "What CPU architecture is the sign-out Lambda built for?",
  /arm64/i,
  "arm64",
  workload(signOut, "architecture", "arm64"),
);
add(
  "What is the sign-in construct ID? Match its exact spelling.",
  /\bSignIn\b/,
  "SignIn",
  workload(signIn, "constructId", "SignIn"),
);
add("Which Node.js runtime major does sign-out use?", /24/, "24", workload(signOut, "runtime", "nodejs24"));
add(
  "How many MiB does the OAuth callback Lambda use?",
  /\b512\b/,
  "512",
  workload(callback, "memoryMiB", 512),
);
add(
  "What timeout in seconds does the OAuth callback declare?",
  /\b30\b/,
  "30",
  workload(callback, "timeoutSeconds", 30),
);
add(
  "What is the exact OAuth callback construct ID?",
  /OAuthCallback/,
  "OAuthCallback",
  workload(callback, "constructId", "OAuthCallback"),
);
add(
  "Which Lambda handles the /demo/tasks route?",
  /lambda:demo-tasks/,
  "lambda:demo-tasks",
  route("route:http:/demo/tasks", "lambda:demo-tasks"),
);
add(
  "Which workload handles the /demo/board route?",
  /lambda:demo-board/,
  "lambda:demo-board",
  route("route:http:/demo/board", "lambda:demo-board"),
);
add(
  "Which workload is behind the /demo/broken route?",
  /lambda:demo-broken/,
  "lambda:demo-broken",
  route("route:http:/demo/broken", "lambda:demo-broken"),
);
add(
  "Name the browser path for sign-in including the API prefix.",
  /\/api\/sign-in/,
  "/api/sign-in",
  route("route:http:/sign-in", "/api/sign-in", "browserPath"),
);
add(
  "Which Lambda handles the WebSocket $connect route?",
  /lambda:ws-connect-route/,
  "lambda:ws-connect-route",
  route("route:ws:$connect", "lambda:ws-connect-route"),
);
add(
  "What is the canonical ID of the bucket member in the reference example stack?",
  /resource:referenceExamples\.documentsBucket/,
  "resource:referenceExamples.documentsBucket",
  {
    tool: "search",
    args: { query: "documentsBucket" },
    matches: (row) => row.id === "resource:referenceExamples.documentsBucket" && row.kind === "member",
  },
);
add(
  "Which Cognito origins resource is connected to sign-in?",
  /resource:cognito\.trustedOriginsCsv/,
  "resource:cognito.trustedOriginsCsv",
  {
    tool: "connections",
    args: { id: signIn, direction: "outgoing" },
    matches: (row) => row.from === signIn && row.to === "resource:cognito.trustedOriginsCsv",
  },
);
add("Give the declared network ID.", /\bapplication\b/, "application", {
  tool: "network",
  args: {},
  matches: (row) => row.id === "application" && (Array.isArray(row.subnets) || row.kind === "network"),
});

function capturedWorkload(capture: string, query: Query) {
  if (!query.matchesWorkload) return false;
  try {
    const rows: unknown = JSON.parse(capture)?.application?.workloads;
    return Array.isArray(rows) && rows.some((row) => record(row) && query.matchesWorkload!(row));
  } catch {
    return false;
  }
}

export function score(index: number, answer: string, capture: string, results: readonly unknown[] = []) {
  const expected = questions[index]!;
  const correct = expected.answer.test(answer);
  const evidence = expected.evidence;
  const supported =
    evidence instanceof RegExp
      ? evidence.test(capture)
      : capturedWorkload(capture, evidence) ||
        results.some(
          (result) =>
            record(result) &&
            !result.error &&
            Array.isArray(result.data) &&
            result.data.some((row) => record(row) && evidence.matches(row)),
        );
  return { correct, grounded: correct && supported };
}
