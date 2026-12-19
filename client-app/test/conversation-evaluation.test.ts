import { test } from "node:test";
import assert from "./support/assert";
import { questions, score } from "./conversation/questions";

test("Task Board scoring distinguishes direct prompt evidence from 16 targeted lookups", () => {
  assert.equal(questions.filter((q) => q.lookup).length, 16);
  assert.equal(questions.filter((q) => !q.lookup).length, 14);
  assert.deepEqual(score(0, "31", '{"workloads":31}'), { correct: true, grounded: true });
  assert.deepEqual(score(0, "31", '{"workloads":310}'), { correct: true, grounded: false });
  for (const [index, { lookup, reference }] of questions.entries()) {
    if (lookup) assert.equal(score(index, reference, reference).grounded, false);
  }
});

test("A matching value must belong to the requested workload, route or connection", () => {
  const signIn = { id: "lambda:sign-in", compute: { memoryMiB: 128 } };
  const other = { ...signIn, id: "lambda:sign-out" };
  const wrong = { ...signIn, compute: { memoryMiB: 512 } };
  const result = (index: number, ...data: object[]) =>
    score(index, questions[index]!.reference, "", [{ data }]).grounded;
  assert.equal(result(1, signIn), true);
  assert.equal(result(1, other, wrong), false);
  assert.equal(result(1, { ...wrong, description: JSON.stringify(signIn) }), false);
  assert.deepEqual(score(1, "512", "", [{ data: [signIn] }]), { correct: false, grounded: false });
  const route = { id: "route:http:/demo/tasks", target: "lambda:demo-tasks" };
  assert.equal(result(22, route), true);
  assert.equal(result(22, { route }), true);
  assert.equal(result(22, { ...route, id: "route:http:/demo/board" }), false);
  const to = "resource:cognito.trustedOriginsCsv";
  assert.equal(result(28, { from: signIn.id, to }), true);
  assert.equal(result(28, { from: other.id, to }), false);
});

test("The packed baseline can ground a route answer from the original workload list", () => {
  const captured = (name: string) =>
    JSON.stringify({
      application: { workloads: [{ id: "lambda:demo-tasks", name, role: "http" }] },
    });
  assert.equal(score(22, "lambda:demo-tasks", captured("/demo/tasks")).grounded, true);
  assert.equal(score(22, "lambda:demo-tasks", captured("/demo/board")).grounded, false);
});
