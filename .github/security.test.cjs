const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const yaml = require('../services/scraper/node_modules/js-yaml');
const root = path.join(__dirname, '..');
const readYaml = file => yaml.load(fs.readFileSync(path.join(root, file), 'utf8'));

test('production jobs require main and preserve existing deployment authentication', () => {
  const workflow = readYaml('.github/workflows/deploy.yml');
  const main = "github.ref == 'refs/heads/main'";
  const completed = name => `(needs.${name}.result == 'success' || needs.${name}.result == 'skipped')`;
  const conditions = {
    changes: main,
    infrastructure: `${main} && needs.changes.outputs.infrastructure == 'true'`,
    services: `always() && !cancelled() && ${main} && needs.changes.result == 'success' && ${completed('infrastructure')} && needs.changes.outputs.services == 'true'`,
    webapp: `always() && !cancelled() && ${main} && needs.changes.result == 'success' && ${completed('infrastructure')} && ${completed('services')} && needs.changes.outputs.webui == 'true'`,
  };
  assert.deepEqual(Object.keys(workflow.jobs).sort(), Object.keys(conditions).sort());
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job.if.trim().replace(/\s+/g, ' '), conditions[name]);
    assert.equal(job.environment, undefined);
    assert.equal(job.env?.SERVERLESS_ACCESS_KEY, undefined);
    for (const step of job.steps) {
      if (step.env?.SERVERLESS_ACCESS_KEY) assert.equal(step.run, 'npx serverless deploy');
    }
  }
});

test('weekly promotion watches only the merge commit push and never dispatches a second deployment', () => {
  const workflow = readYaml('.github/workflows/weekly-develop-to-main.yml');
  const steps = workflow.jobs.promote.steps;
  const watch = steps.find(step => step.name === 'Wait for the main push deployment');
  assert.equal(workflow.permissions.actions, 'read');
  assert.ok(!steps.some(step => /gh workflow run/.test(step.run)));
  assert.deepEqual(readYaml('.github/workflows/deploy.yml').on.push.branches, ['main']);
  const mock = `
    sleep() { :; }
    gh() {
      case "$1 $2" in
        "pr view") [[ "$3" == "$PR_URL" && "$*" == *".mergeCommit.oid"* ]] || exit 2
                   echo "$MERGE_SHA" ;;
        "run list") [[ "$*" == *"--workflow deploy.yml"* && "$*" == *"--branch main"* &&
                       "$*" == *"--event push"* && "$*" == *"--commit $MERGE_SHA"* ]] || exit 2
                    echo "$RUN_ID" ;;
        "run watch") [[ "$3" == 123 && "$*" == *"--exit-status"* ]] || exit 2
                     echo watched
                     return "$RESULT" ;;
        *) exit 2 ;;
      esac
    }
  `;
  for (const [sha, id, result, expected] of [
    ['abc', '123', '0', 0], ['abc', '123', '1', 1], ['', '123', '0', 1], ['abc', '', '0', 1],
  ]) {
    const run = spawnSync('bash', ['-ec', mock + watch.run], {
      encoding: 'utf8', env: { PATH: process.env.PATH, PR_URL: 'fixture', MERGE_SHA: sha, RUN_ID: id, RESULT: result },
    });
    assert.equal(run.status, expected, run.stderr);
    assert.equal(run.stdout.trim(), sha && id ? 'watched' : '');
  }
});

test('PR validation does not receive Terraform Cloud credentials', () => {
  const source = fs.readFileSync(path.join(root, '.github/workflows/pr-checks.yml'), 'utf8');
  assert.ok(!source.includes('TF_API_TOKEN'));
  assert.ok(!source.includes('cli_config_credentials_token'));
});

test('Snyk fails without a token and scans lockfiles without installing PR dependencies', () => {
  const workflow = readYaml('.github/workflows/snyk.yml');
  const job = workflow.jobs['open-source'];
  assert.equal(job.env?.SNYK_TOKEN, undefined);
  const requireToken = job.steps.find(step => step.name === 'Require Snyk configuration');
  for (const [token, expected] of [['', 1], ['unit-test-placeholder', 0]]) {
    const run = spawnSync('sh', ['-c', requireToken.run], { env: { PATH: process.env.PATH, SNYK_TOKEN: token } });
    assert.equal(run.status, expected);
  }
  const scan = job.steps.find(step => step.name === 'Scan dependencies');
  assert.ok(scan.env.SNYK_TOKEN);
  assert.ok(scan.with.args.includes("--file=${{ matrix.project }}/package-lock.json"));
  assert.equal(scan.if, undefined);
  assert.ok(!job.steps.some(step => /npm (ci|install)/.test(step.run || '')));
  for (const project of job.strategy.matrix.project) {
    assert.ok(fs.existsSync(path.join(root, project, 'package-lock.json')));
  }
});

test('API allowlist matches the scheduled feeds and static subreddit API', async () => {
  const configured = require('../services/posts/subreddits.json');
  const schedules = readYaml('services/scraper/serverless.yml').functions.fetchPosts.events
    .filter(event => event.schedule).map(event => event.schedule);
  const scheduled = schedules.filter(schedule => !schedule.input.renewSession).map(schedule => schedule.input.subreddit);
  const { get_subreddits } = require('../services/subreddits/index');
  const response = await get_subreddits({ headers: { origin: 'https://f5.news' } });
  assert.deepEqual(configured, scheduled);
  assert.deepEqual(configured, JSON.parse(response.body).data);
});

test('development services publish ports only on loopback and require credentials', () => {
  const compose = readYaml('resources/data-analysis/docker-compose.yml');
  for (const service of Object.values(compose.services)) {
    for (const port of service.ports || []) assert.ok(port.startsWith('127.0.0.1:'));
  }
  const minio = compose.services.minio.environment.join('\n');
  assert.ok(minio.includes('AWS_ACCESS_KEY_ID:?'));
  assert.ok(minio.includes('AWS_SECRET_ACCESS_KEY:?'));
});

test('manual browser probe runs only main and does not deploy services', () => {
  const workflow = readYaml('.github/workflows/verify-browser-scraper.yml');
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.jobs.verify.if, "github.ref == 'refs/heads/main'");
  assert.equal(workflow.jobs.verify.permissions['id-token'], 'write');
  assert.equal(workflow.on.workflow_dispatch.inputs.all_feeds.default, false);
  assert.equal(workflow.on.workflow_dispatch.inputs.scheduled.default, false);
  assert.equal(workflow.on.workflow_dispatch.inputs.diagnostics.default, "false");
  assert.equal(workflow.on.workflow_dispatch.inputs.diagnostics_public_key.default, '');
  assert.equal(workflow.on.workflow_dispatch.inputs.subreddit.default, 'politics');
  assert.equal(workflow.on.workflow_dispatch.inputs.subreddit.type, 'choice');
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.subreddit.options, require('../services/posts/subreddits.json'));
  assert.equal(workflow.on.workflow_dispatch.inputs.session.default, true);
  assert.equal(workflow.on.workflow_dispatch.inputs.authenticate.default, false);
  assert.equal(workflow.on.workflow_dispatch.inputs.renew_session.default, false);
  assert.equal(workflow.jobs.verify['timeout-minutes'], 55);
  const credentials = workflow.jobs.verify.steps.find(step => step.uses?.startsWith('aws-actions/configure-aws-credentials@'));
  assert.equal(credentials.with['role-duration-seconds'], 3600);
  const commands = workflow.jobs.verify.steps.filter(step => step.run).map(step => step.run);
  assert.deepEqual(commands, ['node scripts/check-browser-deployment.cjs']);
});
