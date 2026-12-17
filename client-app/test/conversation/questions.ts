/** Facts checked against the pinned public Task Board source. Scores require both a correct answer
 * and matching evidence in the supplied capture or returned results. Review qualifiers manually. */
export const questions: { question: string; answer: RegExp; evidence: RegExp; lookup: boolean }[] = [];
function add(question: string, answer: RegExp, evidence: RegExp = answer, lookup = false) {
  questions.push({ question, answer, evidence, lookup });
}
add("How many workloads does this project declare? Give only the number.", /^\D*31\D*$/, /"workloads":31/);
add("What is the sign-in Lambda memory allocation in MiB?", /\b128\b/, /"memory(?:MiB|Size)":128/, true);
add("Name the application.", /task.board/i);
add("How many routes are there?", /\b19\b/, /"routes":19/);
add("How many resources are in this model?", /\b125\b/, /"resources":125/);
add("Which source mode is selected?", /dev(elopment)?\b/i, /"mode":"dev"/);
add("Which database toolkit does the README mention?", /Prisma/i);
add("Which frontend library is in the README?", /React/i);
add("Name the workload ID for GraphQL.", /lambda:graphql-api/);
add("Give the canonical ID of the sign-out Lambda.", /lambda:sign-out/);
add("Name the workload ID for the example agent.", /agent:example-agent/);
add("What is the workflow workload ID?", /workflow:invocation-test-workflow/);
add("What is the database migration task ID?", /task:db-migrate/);
add("Name the Python example Lambda ID.", /lambda:python-example/);
add(
  "Which two math Lambda IDs contain numbers? Give add then multiply.",
  /add-numbers[\s\S]+multiply-numbers/,
);
function lookup(question: string, answer: RegExp, evidence: RegExp) {
  add(question, answer, evidence, true);
}
lookup("How many seconds before the sign-in Lambda times out?", /\b10\b/, /"timeoutSeconds":10/);
lookup("What CPU architecture is the sign-out Lambda built for?", /arm64/i, /"architecture":"arm64"/);
lookup("What is the sign-in construct ID? Match its exact spelling.", /\bSignIn\b/, /"constructId":"SignIn"/);
lookup("Which Node.js runtime major does sign-out use?", /24/, /nodejs24/);
lookup("How many MiB does the OAuth callback Lambda use?", /\b512\b/, /"memory(?:MiB|Size)":512/);
lookup("What timeout in seconds does the OAuth callback declare?", /\b30\b/, /"timeoutSeconds":30/);
lookup("What is the exact OAuth callback construct ID?", /OAuthCallback/, /"constructId":"OAuthCallback"/);
lookup("Which Lambda handles the /demo/tasks route?", /lambda:demo-tasks/, /"target":"lambda:demo-tasks"/);
lookup("Which workload handles the /demo/board route?", /lambda:demo-board/, /"target":"lambda:demo-board"/);
lookup(
  "Which workload is behind the /demo/broken route?",
  /lambda:demo-broken/,
  /"target":"lambda:demo-broken"/,
);
lookup("Name the browser path for sign-in including the API prefix.", /\/api\/sign-in/, /\/api\/sign-in/);
lookup(
  "Which Lambda handles the WebSocket $connect route?",
  /lambda:ws-connect-route/,
  /"target":"lambda:ws-connect-route"/,
);
lookup(
  "What is the canonical ID of the bucket member in the reference example stack?",
  /resource:referenceExamples\.documentsBucket/,
  /resource:referenceExamples\.documentsBucket/,
);
lookup(
  "Which Cognito origins resource is connected to sign-in?",
  /resource:cognito\.trustedOriginsCsv/,
  /resource:cognito\.trustedOriginsCsv/,
);
lookup("Give the declared network ID.", /\bapplication\b/, /"id":"application"/);

export function score(index: number, answer: string, evidence: string) {
  const expected = questions[index]!;
  const correct = expected.answer.test(answer);
  return { correct, grounded: correct && expected.evidence.test(evidence) };
}
