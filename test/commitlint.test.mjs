import assert from 'node:assert/strict'
import test from 'node:test'

import { commitMessagePattern as codeStandardsCommitMessagePattern } from './commitlint/parity.mjs'
import {
  CONVENTIONAL_TYPES,
  commitMessagePattern,
  evaluatePolicy,
  parseScopesCsv,
  parseScopesJson,
  resolveScopesRef,
  resolveSubjectMaxLength,
} from '../.github/actions/commitlint/lint.mjs'

test('commitMessagePattern matches GitHub ruleset regex bounds', () => {
  const pattern = commitMessagePattern(['core', 'ci'])
  assert.equal(
    pattern,
    `^(${CONVENTIONAL_TYPES.join('|')})\\((core|ci)\\)(!)?: ([^\\s.]|[^\\s][^\\n]{0,69}[^\\s.])(\\n|$)`,
  )
  const regex = new RegExp(pattern, 'u')
  assert.equal(regex.test('feat(core): add shared check (#42)'), true)
  assert.equal(regex.test(`feat(core): ${'a'.repeat(71)}`), true)
  assert.equal(regex.test(`feat(core): ${'a'.repeat(72)}`), false)
  assert.equal(regex.test('feat(core): trailing period.'), false)
  assert.equal(regex.test('feat(core):  double space'), false)
  assert.equal(regex.test('feat(core,ci): multi scope'), false)
})

test('evaluatePolicy validates PR title and squash subject length boundary', async () => {
  const ok = await evaluatePolicy({
    eventName: 'pull_request_target',
    prTitle: `feat(core): ${'a'.repeat(64)}`,
    prNumber: '1234',
    scopes: ['core', 'ci'],
    defaultIgnores: false,
    checkSquashSubject: true,
  })
  // 64 + " (#1234)" (8) = 72 > 71 -> must fail
  assert.equal(ok.valid, false)
  assert.equal(ok.failures.length, 1)
  assert.equal(ok.failures[0].label, 'squash commit subject')

  const exact = await evaluatePolicy({
    eventName: 'pull_request_target',
    prTitle: `feat(core): ${'a'.repeat(63)}`,
    prNumber: '1234',
    scopes: ['core', 'ci'],
    defaultIgnores: false,
    checkSquashSubject: true,
  })
  // 63 + " (#1234)" (8) = 71 -> must pass
  assert.equal(exact.valid, true)
})

test('evaluatePolicy catches ruleset mismatches that plain commitlint allows', async () => {
  const multiScope = await evaluatePolicy({
    eventName: 'pull_request_target',
    prTitle: 'feat(core,ci): comma scope',
    prNumber: '12',
    scopes: ['core', 'ci'],
    defaultIgnores: false,
    checkSquashSubject: true,
  })
  assert.equal(multiScope.valid, false)

  const doubleSpace = await evaluatePolicy({
    eventName: 'pull_request_target',
    prTitle: 'feat(core):  double space',
    prNumber: '12',
    scopes: ['core', 'ci'],
    defaultIgnores: false,
    checkSquashSubject: true,
  })
  assert.equal(doubleSpace.valid, false)
})

test('evaluatePolicy supports required-kebab mode and merge_group', async () => {
  const kebabOk = await evaluatePolicy({
    eventName: 'pull_request',
    prTitle: 'fix(release-check): tighten validation',
    scopeMode: 'required-kebab',
  })
  assert.equal(kebabOk.valid, true)

  const kebabBad = await evaluatePolicy({
    eventName: 'pull_request',
    prTitle: 'fix(Bad_Scope): invalid',
    scopeMode: 'required-kebab',
  })
  assert.equal(kebabBad.valid, false)

  const mergeGroup = await evaluatePolicy({
    eventName: 'merge_group',
    queuedMessage: 'feat(core): queued squash (#99)\n\nBody lines ignored.',
    scopes: ['core'],
    defaultIgnores: false,
    checkSquashSubject: true,
    checkCommits: true,
  })
  assert.equal(mergeGroup.valid, true)
  assert.equal(mergeGroup.checked, 1)
})

test('evaluatePolicy validates commit lists when checkCommits is enabled', async () => {
  const badCommit = await evaluatePolicy({
    eventName: 'pull_request',
    prTitle: 'feat(core): valid title',
    scopes: ['core'],
    checkCommits: true,
    commits: [
      { sha: '11111112222222', message: 'feat(core): first commit' },
      { sha: '33333334444444', message: 'wip broken commit' },
    ],
  })
  assert.equal(badCommit.valid, false)
  assert.equal(badCommit.failures.length, 1)
  assert.equal(badCommit.failures[0].label, 'commit 3333333')
})

test('parseScopesJson and parseScopesCsv reject invalid scopes', () => {
  assert.deepEqual(parseScopesJson('{"scopes":["core","ci"],"subjectMaxLength":71}'), {
    scopes: ['core', 'ci'],
    subjectMaxLength: 71,
  })
  assert.deepEqual(parseScopesCsv('core, ci '), ['core', 'ci'])
  assert.throws(() => parseScopesJson('{"scopes":[]}'))
  assert.throws(() => parseScopesJson('{"scopes":["Bad_Scope"]}'))
  assert.throws(() => parseScopesCsv('core,Bad_Scope'))
})

test('resolveScopesRef uses head SHA on pull_request/merge_group and protected base branch on pull_request_target', () => {
  const headSha = 'a'.repeat(40)
  const baseSha = 'b'.repeat(40)
  assert.equal(resolveScopesRef('pull_request', { headSha, baseSha, baseRef: 'develop' }), headSha)
  assert.equal(resolveScopesRef('merge_group', { headSha, baseSha, baseRef: 'refs/heads/develop' }), headSha)
  assert.equal(
    resolveScopesRef('pull_request_target', { headSha, baseSha, baseRef: 'develop' }),
    'refs/heads/develop',
  )
  assert.equal(
    resolveScopesRef('pull_request_target', { headSha, baseSha, baseRef: 'release/1.0' }),
    'refs/heads/release/1.0',
  )
  assert.equal(
    resolveScopesRef('pull_request_target', { headSha, baseSha, baseRef: 'refs/heads/main' }),
    'refs/heads/main',
  )
  assert.equal(resolveScopesRef('pull_request_target', { headSha, baseSha }), baseSha)
  assert.throws(() => resolveScopesRef('pull_request_target', { headSha, baseSha, baseRef: '../evil' }))
  assert.throws(() => resolveScopesRef('merge_group', { headSha: 'not-a-sha', baseSha }))
})

test('commitMessagePattern matches @visorian/code-standards/commitlint byte-for-byte', () => {
  assert.equal(commitMessagePattern(['core', 'ci']), codeStandardsCommitMessagePattern(['core', 'ci']))
  assert.equal(
    commitMessagePattern(['auth', 'oidc', 'sso'], 72),
    codeStandardsCommitMessagePattern(['auth', 'oidc', 'sso'], { subjectMaxLength: 72 }),
  )
  assert.equal(
    commitMessagePattern(['core'], 60),
    codeStandardsCommitMessagePattern(['core'], { subjectMaxLength: 60 }),
  )
})

test('resolveSubjectMaxLength lets scopes-file win unless explicitly overridden', () => {
  assert.equal(resolveSubjectMaxLength('0', 72), 72)
  assert.equal(resolveSubjectMaxLength('', 72), 72)
  assert.equal(resolveSubjectMaxLength(undefined, 72), 72)
  assert.equal(resolveSubjectMaxLength('0', undefined), 71)
  assert.equal(resolveSubjectMaxLength('60', 72), 60)
  assert.throws(() => resolveSubjectMaxLength('1', 72))
  assert.throws(() => resolveSubjectMaxLength('abc', 72))
  assert.throws(() => resolveSubjectMaxLength('-5', 72))
})
