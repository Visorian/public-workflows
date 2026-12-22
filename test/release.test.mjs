import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

function workflow(name) {
  return Bun.YAML.parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8'))
}

test('the release App only writes the caller and publication requires an explicit choice', () => {
  const release = workflow('release-please')
  const [validate, mint, run] = release.jobs.release.steps
  expect(release.permissions).toEqual({})
  expect(release.on.workflow_call.inputs['create-release']).toMatchObject({ type: 'boolean', required: true })
  expect(mint.with).toEqual({
    'client-id': '${{ inputs.app-client-id }}',
    'private-key': '${{ secrets.RELEASE_APP_PRIVATE_KEY }}',
    'permission-contents': 'write',
    'permission-issues': 'write',
    'permission-metadata': 'read',
    'permission-pull-requests': 'write',
  })
  expect(run.with['skip-github-release']).toBe('${{ !inputs.create-release }}')
  for (const [id, key, status] of [['', 'true', 1], ['id', 'false', 1], ['id', 'true', 0]]) {
    expect(spawnSync('bash', ['-c', validate.run], { env: { PATH: process.env.PATH, CLIENT_ID: id, HAS_KEY: key } }).status).toBe(status)
  }
})

const sha = 'a'.repeat(40)
const merged = {
  head: { ref: 'release-please--branches--main--components--widget', repo: { full_name: 'example/widget' } },
  user: { login: 'release[bot]' },
  labels: [{ name: 'autorelease: pending' }],
  merge_commit_sha: sha,
  merged_at: '2026-01-03T00:00:00Z',
  number: 42,
  title: 'chore(widget): release v1.2.3',
}

function resolve(pulls, version = '1.2.3') {
  const step = workflow('release-candidate').jobs.candidate.steps[0]
  // Stand in for the two API responses. Require the manifest at the merge SHA, even on a retry.
  const api = `
    GITHUB_OUTPUT="$(mktemp -p /tmp workflows-release.XXXXXX)"
    trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
    gh() {
      case "$*" in
        *"/pulls "*"base=main "*) echo "$PAGES" ;;
        *"/.release-please-manifest.json?ref=$EXPECTED_SHA "*) echo "$MANIFEST" ;;
        *) echo "Unexpected API request" >&2; return 1 ;;
      esac
    }
  `
  return spawnSync('bash', ['-c', api + step.run], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GITHUB_REPOSITORY: 'example/widget',
      BRANCH: 'main',
      AUTHOR: merged.user.login,
      HEAD_REF: merged.head.ref,
      TITLE_PATTERN: 'chore(widget): release v{version}',
      EXPECTED_SHA: sha,
      PAGES: JSON.stringify([[], pulls]),
      MANIFEST: JSON.stringify({ '.': version }),
    },
  })
}

test('only the expected merged, labelled, same-repository release PR identifies a candidate', () => {
  const unrelated = [
    { ...merged, merged_at: null },
    { ...merged, user: { login: 'someone' } },
    { ...merged, head: { ...merged.head, repo: { full_name: 'another/widget' } } },
    { ...merged, head: { ...merged.head, ref: 'feature' } },
    { ...merged, labels: [] },
  ]
  expect(resolve(unrelated)).toMatchObject({ status: 0, stdout: 'pending=false\n' })
  expect(resolve([...unrelated, merged])).toMatchObject({
    status: 0,
    stdout: `pending=true\nsha=${sha}\nversion=1.2.3\ntag=v1.2.3\npull-request=42\n`,
  })
})

test('ambiguous candidates and inconsistent release metadata stop publication', () => {
  for (const result of [
    resolve([merged, { ...merged, number: 43 }]),
    resolve([{ ...merged, merge_commit_sha: 'main' }]),
    resolve([merged], '1.2.4'),
    resolve([{ ...merged, title: 'chore(widget): release v1.2.3-beta' }], '1.2.3-beta'),
  ]) {
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('pending=true')
  }
})
