import fs from 'node:fs';
import path from 'node:path';

const [
  unitXmlPath,
  integrationXmlPath,
  endpointsJsonPath,
  summaryMdPath,
] = process.argv.slice(2);

const unitJobResult = process.env.UNIT_JOB_RESULT || 'unknown';
const integrationJobResult = process.env.INTEGRATION_JOB_RESULT || 'unknown';

function parseJunitSummary(xmlPath, jobResult) {
  const statusLabel = {
    success: '✅ Passed',
    failure: '❌ Failed',
    skipped: '⏭️ Skipped',
    cancelled: '🚫 Cancelled',
  }[jobResult] || `ℹ️ ${jobResult}`;

  if (!xmlPath || !fs.existsSync(xmlPath)) {
    return {
      status: statusLabel,
      total: '—',
      passed: '—',
      failed: '—',
      skipped: '—',
      duration: '—',
      failedTests: [],
    };
  }

  const xml = fs.readFileSync(xmlPath, 'utf8');
  const readMetric = (key) => {
    const match = xml.match(new RegExp(`<!--\\s*${key}\\s+([0-9.]+)\\s*-->`));
    return match ? Number(match[1]) : null;
  };

  const total = readMetric('tests') ?? 0;
  const passed = readMetric('pass') ?? 0;
  const failed = readMetric('fail') ?? 0;
  const skipped = readMetric('skipped') ?? 0;
  const durationMs = readMetric('duration_ms');
  const duration = durationMs !== null ? `${(durationMs / 1000).toFixed(2)}s` : '—';

  const failedTests = [];
  const failureRegex = /<testcase\b[^>]*\bname="([^"]+)"[^>]*>[\s\S]*?<failure\b/g;
  let m;
  while ((m = failureRegex.exec(xml)) !== null) {
    failedTests.push(m[1]);
  }

  return {
    status: failed > 0 || jobResult === 'failure' ? '❌ Failed' : statusLabel,
    total,
    passed,
    failed,
    skipped,
    duration,
    failedTests,
  };
}

const unit = parseJunitSummary(unitXmlPath, unitJobResult);
const integration = parseJunitSummary(integrationXmlPath, integrationJobResult);

let endpointsInfo = { openapi: '3.0.0', endpoints: [] };
if (endpointsJsonPath && fs.existsSync(endpointsJsonPath)) {
  endpointsInfo = JSON.parse(fs.readFileSync(endpointsJsonPath, 'utf8'));
}

const lines = [
  '<!-- ci-summary:start -->',
  '### Automated CI Summary',
  '',
  '#### Test Results',
  '| Suite | Status | Total | Passed | Failed | Skipped | Duration |',
  '| :--- | :--- | ---: | ---: | ---: | ---: | ---: |',
  `| Unit & Swagger Tests | ${unit.status} | ${unit.total} | ${unit.passed} | ${unit.failed} | ${unit.skipped} | ${unit.duration} |`,
  `| Integration Tests (PostgreSQL) | ${integration.status} | ${integration.total} | ${integration.passed} | ${integration.failed} | ${integration.skipped} | ${integration.duration} |`,
  '',
];

const allFailed = [...unit.failedTests, ...integration.failedTests];
if (allFailed.length > 0) {
  lines.push('**Failed test cases:**');
  for (const name of allFailed) {
    lines.push(`- \`${name}\``);
  }
  lines.push('');
}

lines.push(`#### Documented Endpoints (Swagger / OpenAPI ${endpointsInfo.openapi})`);
if (endpointsInfo.endpoints.length > 0) {
  lines.push('| Method | Path | Tag | Summary |');
  lines.push('| :--- | :--- | :--- | :--- |');
  for (const ep of endpointsInfo.endpoints) {
    lines.push(`| \`${ep.method}\` | \`${ep.path}\` | ${ep.tags} | ${ep.summary} |`);
  }
} else {
  lines.push('_No Swagger endpoints found in `docs/yaml/**/*.yaml`._');
}

lines.push('<!-- ci-summary:end -->');

const markdown = `${lines.join('\n')}\n`;

if (summaryMdPath) {
  fs.mkdirSync(path.dirname(summaryMdPath), { recursive: true });
  fs.writeFileSync(summaryMdPath, markdown);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}
