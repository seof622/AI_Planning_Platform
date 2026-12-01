import assert from "node:assert/strict";
import test from "node:test";

import {
  EVALUATION_SCHEMA_VERSION,
  EvaluationApiError,
  buildModelComparison,
  comparisonFor,
  createCheckpoint,
  evaluateResult,
  graphIssues,
  validateCheckpoint,
  validateBaseline,
  validateCases,
  withRetry,
} from "../../scripts/runPlanningEvaluation.mjs";

const testCase = {
  id: "quality-case",
  title: "Quality case",
  request: { requirement: "실행 계획을 만들어줘." },
  expectations: {
    forbiddenTerms: ["금지"],
    minimumNodeCount: 2,
    minimumRoadmapStepCount: 2,
    requiredRoadmapTerms: ["완료"],
    requiredTerms: ["준비"],
  },
};

function validResult() {
  return {
    edges: [
      {
        id: "edge-prepare-execute",
        source: "node-prepare",
        target: "node-execute",
      },
    ],
    metadata: {
      model: "test-model",
      promptVersion: "planning-prompt-v2",
    },
    nodes: [
      { id: "node-prepare", label: "준비" },
      { id: "node-execute", label: "실행" },
    ],
    roadmap: [
      {
        componentNodeIds: ["node-prepare"],
        dependsOn: [],
        description: "필요한 준비 항목을 확인하고 완료한다.",
        id: "step-prepare",
        order: 1,
        title: "준비",
      },
      {
        componentNodeIds: ["node-execute"],
        dependsOn: ["step-prepare"],
        description: "준비 결과를 사용해 실행하고 완료한다.",
        id: "step-execute",
        order: 2,
        title: "실행",
      },
    ],
    summary: "준비 후 실행하는 계획",
  };
}

function check(result, name) {
  return result.checks.find((item) => item.name === name);
}

test("valid result passes all quality checks", () => {
  const evaluated = evaluateResult(testCase, validResult());

  assert.equal(evaluated.passed, true);
  assert.equal(evaluated.score, 1);
  assert.deepEqual(evaluated.graphIssues, []);
});

test("component and roadmap cycles are reported", () => {
  const result = validResult();
  result.edges.push({
    id: "edge-execute-prepare",
    source: "node-execute",
    target: "node-prepare",
  });
  result.roadmap[0].dependsOn = ["step-execute"];

  assert.deepEqual(graphIssues(result), [
    "component graph contains a cycle",
    "roadmap dependency graph contains a cycle",
  ]);
});

test("duplicate labels, order gaps, reversed dependencies, and missing coverage fail", () => {
  const result = validResult();
  result.nodes[1].label = " 준비 ";
  result.roadmap[0].componentNodeIds = [];
  result.roadmap[0].dependsOn = ["step-execute"];
  result.roadmap[1].order = 3;

  const evaluated = evaluateResult(testCase, result);

  assert.equal(check(evaluated, "distinctNodeLabels").passed, false);
  assert.equal(check(evaluated, "contiguousRoadmapOrders").passed, false);
  assert.equal(check(evaluated, "dependenciesPrecedeSteps").passed, false);
  assert.equal(check(evaluated, "roadmapCoversAllNodes").passed, false);
  assert.equal(check(evaluated, "executableRoadmapSteps").passed, false);
});

test("case validation rejects duplicate ids, invalid roadmap terms and invalid assumptions", () => {
  assert.throws(
    () => validateCases([testCase, structuredClone(testCase)]),
    /Duplicate evaluation case id/,
  );
  const invalid = structuredClone(testCase);
  invalid.expectations.requiredRoadmapTerms = "완료";
  assert.throws(() => validateCases([invalid]), /Invalid expectations/);
  assert.throws(() => validateCases([{
    ...testCase,
    request: { ...testCase.request, confirmedReview: { assumptions: [" "] } },
  }]), /Invalid confirmed assumptions/);
});

test("baseline schema is enforced and comparison marks score changes", () => {
  const baseline = {
    averageScore: 0.5,
    evaluatedAt: "2026-07-28T00:00:00.000Z",
    evaluationSchemaVersion: EVALUATION_SCHEMA_VERSION,
    results: [
      {
        caseId: "quality-case",
        metadata: { promptVersion: "planning-prompt-v1" },
        passed: false,
        score: 0.5,
      },
    ],
  };
  const report = {
    averageScore: 1,
    results: [
      {
        caseId: "quality-case",
        metadata: { promptVersion: "planning-prompt-v2" },
        passed: true,
        score: 1,
      },
    ],
  };

  validateBaseline(baseline);
  assert.throws(
    () => validateBaseline({ ...baseline, evaluationSchemaVersion: "v1" }),
    /Baseline evaluation schema/,
  );
  assert.deepEqual(comparisonFor(report, baseline), {
    averageScoreDelta: 0.5,
    baselineEvaluatedAt: baseline.evaluatedAt,
    baselinePromptVersions: ["planning-prompt-v1"],
    caseDeltas: [
      {
        caseId: "quality-case",
        passedDelta: "improved",
        scoreDelta: 0.5,
      },
    ],
  });
});

test("retry handles transient API errors and stops after success", async () => {
  let attempts = 0;
  const retries = [];
  const result = await withRetry(
    async () => {
      attempts += 1;
      if (attempts === 1) throw new EvaluationApiError(502, "timeout");
      return "ok";
    },
    {
      maxAttempts: 2,
      onRetry: (error, nextAttempt) => {
        retries.push([error.status, nextAttempt]);
      },
      sleep: async () => {},
    },
  );

  assert.equal(result, "ok");
  assert.equal(attempts, 2);
  assert.deepEqual(retries, [[502, 2]]);
});

test("retry does not repeat non-transient API errors", async () => {
  let attempts = 0;
  await assert.rejects(
    withRetry(
      async () => {
        attempts += 1;
        throw new EvaluationApiError(422, "invalid request");
      },
      { maxAttempts: 2, sleep: async () => {} },
    ),
    /API 422/,
  );
  assert.equal(attempts, 1);
});

test("checkpoint validation protects dataset and model compatibility", () => {
  const cases = [testCase];
  const checkpoint = createCheckpoint({
    cases,
    model: "gpt-5-mini",
    results: [evaluateResult(testCase, validResult())],
    startedAt: "2026-08-18T00:00:00.000Z",
  });

  validateCheckpoint(checkpoint, { cases, model: "gpt-5-mini" });
  assert.throws(
    () => validateCheckpoint(checkpoint, { cases, model: "gpt-5.6-luna" }),
    /model does not match/,
  );
  assert.throws(
    () =>
      validateCheckpoint(checkpoint, {
        cases: [{ ...testCase, id: "different-case" }],
        model: "gpt-5-mini",
      }),
    /cases do not match/,
  );
  assert.throws(
    () => validateCheckpoint(checkpoint, {
      cases: [{ ...testCase, request: { requirement: "Changed input" } }],
      model: "gpt-5-mini",
    }),
    /case content does not match/,
  );
});

test("model comparison aggregates shared cases and keeps missing metrics unknown", () => {
  const cases = [testCase, { ...testCase, id: "second" }];
  const { caseDigest } = createCheckpoint({ cases });
  const reportFor = (model, telemetry) => ({
    model,
    caseCount: cases.length,
    caseDigest,
    passedCount: 2,
    averageScore: 1,
    results: cases.map((item, index) => ({
      ...evaluateResult(item, validResult()),
      metadata: {
        model, promptVersion: "v2", workflowVersion: "v1",
        evaluationTelemetry: { modelSelection: "query", ...telemetry[index] },
      },
    })),
  });
  const reports = [
    reportFor("first", [
      { elapsedMs: 700, usage: { total_tokens: 300 }, estimatedCost: 0.001, rateVersion: "rates-v1" },
      { elapsedMs: 1300, usage: { total_tokens: 700 }, estimatedCost: 0.003, rateVersion: "rates-v1" },
    ]),
    reportFor("second", [{ elapsedMs: 500, usage: { total_tokens: 100 } }, { elapsedMs: 900 }]),
  ];

  const comparison = buildModelComparison(reports);
  assert.equal(comparison.promptVersion, "v2");
  assert.deepEqual(comparison.models.map(({ results, ...summary }) => summary), [
    { model: "first", averageScore: 1, passedCount: 2, averageElapsedMs: 1000,
      averageTotalTokens: 500, estimatedTotalCost: 0.004, rateVersion: "rates-v1" },
    { model: "second", averageScore: 1, passedCount: 2, averageElapsedMs: 700,
      averageTotalTokens: null, estimatedTotalCost: null, rateVersion: null },
  ]);
  assert.equal(comparison.models[0].results.length, cases.length);
  assert.throws(() => buildModelComparison([reports[0], { ...reports[1], caseDigest: "other-input" }]), /same case content/);
  reports[1].results[0].metadata.promptVersion = "v3";
  assert.throws(() => buildModelComparison(reports), /one known prompt and workflow version/);
});
