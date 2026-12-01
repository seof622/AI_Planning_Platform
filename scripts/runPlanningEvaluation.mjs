import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const DEFAULT_CASES = path.resolve(
  "tests/evaluation/cases/representative-planning-cases.json",
);
const DEFAULT_REPORT_DIR = path.resolve("tests/evaluation/reports");
export const EVALUATION_SCHEMA_VERSION = "planning-quality-v2";

function parseArguments(argv) {
  const options = {
    baseUrl: "http://localhost:8000",
    baselinePath: undefined,
    caseIds: [],
    casesPath: DEFAULT_CASES,
    dryRun: false,
    maxAttempts: 2,
    model: undefined,
    models: undefined,
    outputDir: DEFAULT_REPORT_DIR,
    resume: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--dry-run") {
      options.dryRun = true;
    } else if (argument === "--baseline") {
      options.baselinePath = path.resolve(argv[++index]);
    } else if (argument === "--base-url") {
      options.baseUrl = argv[++index];
    } else if (argument === "--cases") {
      options.casesPath = path.resolve(argv[++index]);
    } else if (argument === "--case") {
      options.caseIds.push(argv[++index]);
    } else if (argument === "--model") {
      options.model = argv[++index];
    } else if (argument === "--models") {
      options.models = (argv[++index] ?? "").split(",").map((model) => model.trim());
    } else if (argument === "--max-attempts") {
      options.maxAttempts = Number.parseInt(argv[++index], 10);
    } else if (argument === "--output-dir") {
      options.outputDir = path.resolve(argv[++index]);
    } else if (argument === "--resume") {
      options.resume = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1) {
    throw new Error("--max-attempts must be a positive integer.");
  }
  if (options.models && (
    options.model || options.baselinePath || options.models.length < 2 ||
    options.models.some((model) => !model) || new Set(options.models).size !== options.models.length
  )) {
    throw new Error("--models requires at least two distinct model IDs and cannot be used with --model or --baseline.");
  }
  return options;
}

export function validateCases(cases) {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error("Evaluation cases must be a non-empty array.");
  }
  const ids = new Set();
  for (const item of cases) {
    if (!item.id || !item.title || !item.request?.requirement) {
      throw new Error("Every case needs id, title, and request.requirement.");
    }
    if (ids.has(item.id)) {
      throw new Error(`Duplicate evaluation case id: ${item.id}`);
    }
    ids.add(item.id);
    const confirmedReview = item.request.confirmedReview;
    if (confirmedReview !== undefined && (
      !Array.isArray(confirmedReview?.assumptions) ||
      confirmedReview.assumptions.some((assumption) => typeof assumption !== "string" || !assumption.trim())
    )) {
      throw new Error(`Invalid confirmed assumptions for case: ${item.id}`);
    }
    const expectations = item.expectations;
    if (
      !expectations ||
      !Array.isArray(expectations.requiredTerms) ||
      !Array.isArray(expectations.forbiddenTerms) ||
      (expectations.requiredRoadmapTerms !== undefined &&
        !Array.isArray(expectations.requiredRoadmapTerms)) ||
      !Number.isInteger(expectations.minimumNodeCount) ||
      !Number.isInteger(expectations.minimumRoadmapStepCount)
    ) {
      throw new Error(`Invalid expectations for case: ${item.id}`);
    }
  }
}

function normalizedLabel(label) {
  return label.trim().toLocaleLowerCase("ko-KR").replaceAll(/\s+/g, " ");
}

function findCycle(ids, dependenciesFor) {
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dependency of dependenciesFor(id)) {
      if (ids.has(dependency) && visit(dependency)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  }
  return [...ids].some(visit);
}

function searchableText(result) {
  return JSON.stringify({
    edges: result.edges,
    nodes: result.nodes,
    roadmap: result.roadmap,
    summary: result.summary,
  }).toLocaleLowerCase("ko-KR");
}

export function graphIssues(result) {
  const issues = [];
  const nodeIds = new Set(result.nodes.map((node) => node.id));
  const stepIds = new Set(result.roadmap.map((step) => step.id));
  const nodeDependencies = new Map(
    result.nodes.map((node) => [node.id, []]),
  );
  const stepDependencies = new Map(
    result.roadmap.map((step) => [step.id, step.dependsOn]),
  );
  for (const edge of result.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      issues.push(`edge ${edge.id} references an unknown node`);
    }
    if (edge.source === edge.target) {
      issues.push(`edge ${edge.id} references itself`);
    }
    if (nodeDependencies.has(edge.target)) {
      nodeDependencies.get(edge.target).push(edge.source);
    }
  }
  for (const step of result.roadmap) {
    for (const dependency of step.dependsOn) {
      if (!stepIds.has(dependency)) {
        issues.push(`step ${step.id} references an unknown dependency`);
      }
    }
    for (const nodeId of step.componentNodeIds ?? []) {
      if (!nodeIds.has(nodeId)) {
        issues.push(`step ${step.id} references an unknown node`);
      }
    }
  }
  if (findCycle(nodeIds, (id) => nodeDependencies.get(id) ?? [])) {
    issues.push("component graph contains a cycle");
  }
  if (findCycle(stepIds, (id) => stepDependencies.get(id) ?? [])) {
    issues.push("roadmap dependency graph contains a cycle");
  }
  return issues;
}

export function evaluateResult(testCase, result) {
  const text = searchableText(result);
  const requiredTerms = testCase.expectations.requiredTerms.map((term) => ({
    passed: text.includes(term.toLocaleLowerCase("ko-KR")),
    term,
  }));
  const forbiddenTerms = testCase.expectations.forbiddenTerms.map((term) => ({
    passed: !text.includes(term.toLocaleLowerCase("ko-KR")),
    term,
  }));
  const issues = graphIssues(result);
  const roadmapText = JSON.stringify(result.roadmap).toLocaleLowerCase("ko-KR");
  const requiredRoadmapTerms = (
    testCase.expectations.requiredRoadmapTerms ?? []
  ).map((term) => ({
    passed: roadmapText.includes(term.toLocaleLowerCase("ko-KR")),
    term,
  }));
  const labels = result.nodes.map((node) => normalizedLabel(node.label));
  const uniqueLabels = new Set(labels);
  const orders = result.roadmap.map((step) => step.order).sort((a, b) => a - b);
  const contiguousOrders = orders.every((order, index) => order === index + 1);
  const orderByStep = new Map(
    result.roadmap.map((step) => [step.id, step.order]),
  );
  const dependenciesPrecedeSteps = result.roadmap.every((step) =>
    step.dependsOn.every(
      (dependency) => (orderByStep.get(dependency) ?? Infinity) < step.order,
    ),
  );
  const coveredNodeIds = new Set(
    result.roadmap.flatMap((step) => step.componentNodeIds ?? []),
  );
  const nodeCoverage =
    result.roadmap.length === 0 ||
    result.nodes.every((node) => coveredNodeIds.has(node.id));
  const executableSteps = result.roadmap.every(
    (step) =>
      step.description.trim().length >= 12 &&
      (step.componentNodeIds?.length ?? 0) > 0,
  );
  const checks = [
    {
      name: "minimumNodeCount",
      passed: result.nodes.length >= testCase.expectations.minimumNodeCount,
    },
    {
      name: "minimumRoadmapStepCount",
      passed:
        result.roadmap.length >=
        testCase.expectations.minimumRoadmapStepCount,
    },
    { name: "graphConsistency", passed: issues.length === 0 },
    { name: "distinctNodeLabels", passed: uniqueLabels.size === labels.length },
    { name: "contiguousRoadmapOrders", passed: contiguousOrders },
    { name: "dependenciesPrecedeSteps", passed: dependenciesPrecedeSteps },
    { name: "roadmapCoversAllNodes", passed: nodeCoverage },
    { name: "executableRoadmapSteps", passed: executableSteps },
    ...requiredTerms.map((item) => ({
      name: `requiredTerm:${item.term}`,
      passed: item.passed,
    })),
    ...forbiddenTerms.map((item) => ({
      name: `forbiddenTerm:${item.term}`,
      passed: item.passed,
    })),
    ...requiredRoadmapTerms.map((item) => ({
      name: `requiredRoadmapTerm:${item.term}`,
      passed: item.passed,
    })),
  ];
  const passedCount = checks.filter((check) => check.passed).length;
  return {
    caseId: testCase.id,
    checks,
    graphIssues: issues,
    metadata: result.metadata,
    passed: passedCount === checks.length,
    score: Number((passedCount / checks.length).toFixed(3)),
    title: testCase.title,
  };
}

export function comparisonFor(report, baseline) {
  const baselineByCase = new Map(
    baseline.results.map((item) => [item.caseId, item]),
  );
  return {
    averageScoreDelta: Number(
      (report.averageScore - baseline.averageScore).toFixed(3),
    ),
    baselineEvaluatedAt: baseline.evaluatedAt,
    baselinePromptVersions: [
      ...new Set(baseline.results.map((item) => item.metadata?.promptVersion)),
    ].filter(Boolean),
    caseDeltas: report.results.map((item) => {
      const baselineItem = baselineByCase.get(item.caseId);
      return {
        caseId: item.caseId,
        passedDelta:
          baselineItem === undefined
            ? "new"
            : item.passed === baselineItem.passed
              ? "unchanged"
              : item.passed
                ? "improved"
                : "regressed",
        scoreDelta:
          baselineItem === undefined
            ? null
            : Number((item.score - baselineItem.score).toFixed(3)),
      };
    }),
  };
}

export function validateBaseline(baseline) {
  if (
    !baseline ||
    !Array.isArray(baseline.results) ||
    !Number.isFinite(baseline.averageScore)
  ) {
    throw new Error("Baseline must be a planning evaluation JSON report.");
  }
  if (baseline.evaluationSchemaVersion !== EVALUATION_SCHEMA_VERSION) {
    throw new Error(
      `Baseline evaluation schema must be ${EVALUATION_SCHEMA_VERSION}.`,
    );
  }
}

export class EvaluationApiError extends Error {
  constructor(status, body) {
    super(`API ${status}: ${body.slice(0, 500)}`);
    this.name = "EvaluationApiError";
    this.status = status;
  }
}

export function isRetryableError(error) {
  return (
    error instanceof EvaluationApiError &&
    [408, 429, 502, 503, 504].includes(error.status)
  );
}

export async function withRetry(
  operation,
  {
    maxAttempts = 2,
    onRetry = () => {},
    sleep = delay,
  } = {},
) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isRetryableError(error)) throw error;
      onRetry(error, attempt + 1);
      await sleep(2 ** (attempt - 1) * 1000);
    }
  }
  throw lastError;
}

async function generateResult(testCase, options) {
  const request = structuredClone(testCase.request);
  const url = new URL(`${options.baseUrl.replace(/\/$/, "")}/planning/generate`);
  if (options.models) {
    if (request.options) delete request.options.model;
    url.searchParams.set("model", options.model);
  } else if (options.model) {
    request.options = { ...(request.options ?? {}), model: options.model };
  }
  const response = await fetch(url, {
    body: JSON.stringify(request),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const body = await response.text();
    throw new EvaluationApiError(response.status, body);
  }
  const result = await response.json();
  if (options.models && (result.metadata?.evaluationTelemetry?.modelSelection !== "query" ||
    result.metadata.model !== options.model)) {
    throw new Error(`The evaluation API did not confirm independent routing for model ${options.model}.`);
  }
  return result;
}

function digestCases(cases) {
  return createHash("sha256").update(JSON.stringify(cases)).digest("hex");
}

export function createCheckpoint({ cases, model, results = [], startedAt }) {
  return {
    caseIds: cases.map((item) => item.id),
    caseDigest: digestCases(cases),
    evaluationSchemaVersion: EVALUATION_SCHEMA_VERSION,
    model: model ?? null,
    results,
    startedAt: startedAt ?? new Date().toISOString(),
  };
}

export function validateCheckpoint(checkpoint, { cases, model, requireCaseDigest = false }) {
  if (
    !checkpoint ||
    checkpoint.evaluationSchemaVersion !== EVALUATION_SCHEMA_VERSION ||
    !Array.isArray(checkpoint.caseIds) ||
    !Array.isArray(checkpoint.results)
  ) {
    throw new Error("Resume checkpoint has an incompatible evaluation schema.");
  }
  const expectedCaseIds = cases.map((item) => item.id);
  if (JSON.stringify(checkpoint.caseIds) !== JSON.stringify(expectedCaseIds)) {
    throw new Error("Resume checkpoint cases do not match the current dataset.");
  }
  if ((checkpoint.caseDigest || requireCaseDigest) && checkpoint.caseDigest !== digestCases(cases)) {
    throw new Error("Resume checkpoint case content does not match the current dataset.");
  }
  if ((checkpoint.model ?? null) !== (model ?? null)) {
    throw new Error("Resume checkpoint model does not match the requested model.");
  }
  const expectedIds = new Set(expectedCaseIds);
  const resultIds = checkpoint.results.map((item) => item.caseId);
  if (
    new Set(resultIds).size !== resultIds.length ||
    resultIds.some((id) => !expectedIds.has(id))
  ) {
    throw new Error("Resume checkpoint contains invalid case results.");
  }
}

async function saveCheckpoint(checkpointPath, checkpoint) {
  await mkdir(path.dirname(checkpointPath), { recursive: true });
  await writeFile(
    checkpointPath,
    `${JSON.stringify(checkpoint, null, 2)}\n`,
    "utf8",
  );
}

function markdownReport(report) {
  const lines = [
    "# Planning Evaluation Report",
    "",
    `- Evaluated at: ${report.evaluatedAt}`,
    `- Passed: ${report.passedCount}/${report.caseCount}`,
    `- Average score: ${report.averageScore}`,
    ...(report.comparison
      ? [
          `- Baseline average delta: ${report.comparison.averageScoreDelta >= 0 ? "+" : ""}${report.comparison.averageScoreDelta}`,
          `- Baseline prompt: ${report.comparison.baselinePromptVersions.join(", ") || "unknown"}`,
        ]
      : []),
    "",
  ];
  for (const item of report.results) {
    lines.push(
      `## ${item.passed ? "PASS" : "FAIL"} · ${item.title}`,
      "",
      `- Case: \`${item.caseId}\``,
      `- Score: ${item.score}`,
      `- Model: ${item.metadata?.model ?? "unknown"}`,
      `- Prompt: ${item.metadata?.promptVersion ?? "unknown"}`,
      ...(report.comparison
        ? [
            `- Baseline delta: ${
              report.comparison.caseDeltas.find(
                (delta) => delta.caseId === item.caseId,
              )?.scoreDelta ?? "new"
            }`,
          ]
        : []),
      "",
      ...item.checks.map(
        (check) => `- [${check.passed ? "x" : " "}] ${check.name}`,
      ),
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}

async function runEvaluation(cases, options) {
  await mkdir(options.outputDir, { recursive: true });
  const checkpointPath = path.join(options.outputDir, "checkpoint.json");
  let checkpoint;
  if (options.resume) {
    try {
      checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      if (!options.models) {
        throw new Error(`Resume checkpoint not found: ${checkpointPath}`);
      }
    }
  }
  if (checkpoint) {
    validateCheckpoint(checkpoint, { cases, model: options.model, requireCaseDigest: Boolean(options.models) });
  } else {
    checkpoint = createCheckpoint({ cases, model: options.model });
    await saveCheckpoint(checkpointPath, checkpoint);
  }

  const resultsByCase = new Map(
    checkpoint.results.map((item) => [item.caseId, item]),
  );
  for (const testCase of cases) {
    if (resultsByCase.has(testCase.id)) {
      process.stdout.write(`Skipping ${testCase.id} (checkpoint).\n`);
      continue;
    }
    process.stdout.write(`Evaluating ${testCase.id}...\n`);
    const generated = await withRetry(
      () => generateResult(testCase, options),
      {
        maxAttempts: options.maxAttempts,
        onRetry: (error, nextAttempt) => {
          process.stderr.write(
            `${testCase.id} failed with API ${error.status}; retrying attempt ${nextAttempt}/${options.maxAttempts}.\n`,
          );
        },
      },
    );
    const evaluated = evaluateResult(testCase, generated);
    if (options.models) evaluated.generatedPlan = generated;
    resultsByCase.set(testCase.id, evaluated);
    checkpoint.results = cases
      .filter((item) => resultsByCase.has(item.id))
      .map((item) => resultsByCase.get(item.id));
    await saveCheckpoint(checkpointPath, checkpoint);
  }
  const results = cases.map((item) => resultsByCase.get(item.id));
  const evaluatedAt = new Date().toISOString();
  const report = {
    averageScore: Number(
      (
        results.reduce((sum, item) => sum + item.score, 0) / results.length
      ).toFixed(3),
    ),
    caseCount: results.length,
    caseDigest: checkpoint.caseDigest,
    evaluationSchemaVersion: EVALUATION_SCHEMA_VERSION,
    evaluatedAt,
    model: options.model ?? null,
    passedCount: results.filter((item) => item.passed).length,
    results,
  };
  if (options.baselinePath) {
    const baseline = JSON.parse(await readFile(options.baselinePath, "utf8"));
    validateBaseline(baseline);
    report.comparison = comparisonFor(report, baseline);
  }
  const fileStamp = evaluatedAt.replaceAll(":", "-").replace(/\.\d{3}Z$/, "Z");
  const jsonPath = path.join(options.outputDir, `${fileStamp}.json`);
  const markdownPath = path.join(options.outputDir, `${fileStamp}.md`);
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(markdownPath, markdownReport(report), "utf8");
  checkpoint.completedAt = evaluatedAt;
  checkpoint.reportPaths = { json: jsonPath, markdown: markdownPath };
  await saveCheckpoint(checkpointPath, checkpoint);
  process.stdout.write(
    `Saved evaluation reports:\n${jsonPath}\n${markdownPath}\n`,
  );
  return report;
}

function totalWhenKnown(values) {
  return values.every(Number.isFinite) ? values.reduce((sum, value) => sum + value, 0) : null;
}

export function buildModelComparison(reports) {
  const reference = reports[0];
  const allResults = reports.flatMap((report) => report.results);
  const promptVersions = new Set(allResults.map((item) => item.metadata?.promptVersion));
  const workflowVersions = new Set(allResults.map((item) => item.metadata?.workflowVersion));
  if (!reference.caseDigest || reports.some((report) => (
    report.caseDigest !== reference.caseDigest || report.caseCount !== reference.caseCount ||
    report.results.some((result, index) => result.caseId !== reference.results[index]?.caseId)
  ))) {
    throw new Error("Model comparison requires the same case content and order for every model.");
  }
  const [promptVersion] = promptVersions;
  const [workflowVersion] = workflowVersions;
  if (promptVersions.size !== 1 || workflowVersions.size !== 1 || !promptVersion || !workflowVersion) {
    throw new Error("Model comparison requires one known prompt and workflow version.");
  }

  return {
    caseCount: reference.caseCount,
    caseDigest: reference.caseDigest,
    evaluationSchemaVersion: EVALUATION_SCHEMA_VERSION,
    evaluatedAt: new Date().toISOString(),
    promptVersion,
    workflowVersion,
    models: reports.map((report) => {
      if (report.results.some((result) => result.metadata?.model !== report.model ||
        result.metadata?.evaluationTelemetry?.modelSelection !== "query")) {
        throw new Error(`Comparison is missing independent routing for model ${report.model}.`);
      }
      const telemetry = report.results.map((result) => result.metadata?.evaluationTelemetry);
      const elapsedMs = totalWhenKnown(telemetry.map((item) => item?.elapsedMs));
      const tokens = totalWhenKnown(telemetry.map((item) => item?.usage?.total_tokens));
      const cost = totalWhenKnown(telemetry.map((item) => item?.estimatedCost));
      const rateVersions = new Set(telemetry.map((item) => item?.rateVersion));
      const rateVersion = rateVersions.size === 1 ? telemetry[0]?.rateVersion ?? null : null;
      return {
        model: report.model,
        averageScore: report.averageScore,
        passedCount: report.passedCount,
        averageElapsedMs: elapsedMs === null ? null : Math.round(elapsedMs / report.caseCount),
        averageTotalTokens: tokens === null ? null : Math.round(tokens / report.caseCount),
        estimatedTotalCost: cost === null || rateVersion === null ? null : Number(cost.toFixed(8)),
        rateVersion,
        results: report.results,
      };
    }),
  };
}

function modelComparisonMarkdown(report) {
  const value = (number) => number ?? "Unknown";
  const lines = [
    "# Planning Model Comparison",
    "",
    `${report.caseCount} cases with prompt \`${report.promptVersion}\` and workflow \`${report.workflowVersion}\`.`,
    "",
    "| Model | Passed | Average quality score | Mean API execution (ms) | Mean total tokens | Estimated run cost (USD) | Rates |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const model of report.models) {
    lines.push(markdownRow([
      model.model, `${model.passedCount}/${report.caseCount}`, model.averageScore,
      model.averageElapsedMs, model.averageTotalTokens, model.estimatedTotalCost, model.rateVersion,
    ].map(value)));
  }
  lines.push(
    "",
    "| Case | Model | Quality score | API execution (ms) | Input tokens | Output tokens | Total tokens | Estimated cost (USD) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const model of report.models) {
    for (const result of model.results) {
      const telemetry = result.metadata?.evaluationTelemetry;
      lines.push(markdownRow([
        result.caseId, model.model, result.score, telemetry?.elapsedMs, telemetry?.usage?.input_tokens,
        telemetry?.usage?.output_tokens, telemetry?.usage?.total_tokens, telemetry?.estimatedCost,
      ].map(value)));
    }
  }
  return `${lines.join("\n")}\n`;
}

function markdownRow(values) {
  const cells = values.map((value) => String(value).replaceAll("|", "\\|").replaceAll(/[\r\n]+/g, " "));
  return `| ${cells.join(" | ")} |`;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  let cases = JSON.parse(await readFile(options.casesPath, "utf8"));
  validateCases(cases);
  if (options.caseIds.length) {
    for (const id of options.caseIds) {
      if (!cases.some((item) => item.id === id)) throw new Error(`Unknown evaluation case: ${id}`);
    }
    cases = cases.filter((item) => options.caseIds.includes(item.id));
  }
  if (options.dryRun) {
    const generationCount = options.models ? ` ${options.models.length * cases.length} generations planned.` : "";
    process.stdout.write(`Validated ${cases.length} evaluation cases.${generationCount}\n`);
    return;
  }

  if (!options.models) {
    const report = await runEvaluation(cases, options);
    if (report.passedCount !== report.caseCount) process.exitCode = 1;
    return;
  }

  const reports = [];
  for (const [index, model] of options.models.entries()) {
    process.stdout.write(`Evaluating model ${model}...\n`);
    const outputDir = path.join(options.outputDir, `model-${index + 1}`);
    reports.push(await runEvaluation(cases, { ...options, model, outputDir }));
  }
  const comparison = buildModelComparison(reports);
  const jsonPath = path.join(options.outputDir, "model-comparison.json");
  const markdownPath = path.join(options.outputDir, "model-comparison.md");
  await writeFile(jsonPath, `${JSON.stringify(comparison, null, 2)}\n`, "utf8");
  await writeFile(markdownPath, modelComparisonMarkdown(comparison), "utf8");
  process.stdout.write(`Saved model comparison reports:\n${jsonPath}\n${markdownPath}\n`);
  if (reports.some((report) => report.passedCount !== report.caseCount)) process.exitCode = 1;
}

const isDirectExecution =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
