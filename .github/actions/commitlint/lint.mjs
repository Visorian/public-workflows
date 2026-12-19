import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import conventional from '@commitlint/config-conventional'
import lint from '@commitlint/lint'
import load from '@commitlint/load'

const SCOPE_NAME = /^[a-z0-9][a-z0-9-]*$/u
const KEBAB_SCOPE = /^[a-z0-9]+(-[a-z0-9]+)*$/u
const HEX_SHA = /^[0-9a-f]{40}$/u
const SAFE_GIT_REF = /^(?!\/)(?!.*\.\.)(?!.*[\s~^:?*[\]\\])[^\x00-\x1f\x7f]+$/u
const SAFE_REPO_PATH = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]+$/u
const MAX_PR_COMMITS = 250

export const CONVENTIONAL_TYPES = conventional.rules['type-enum'][2]

export function commitMessagePattern(scopes, subjectMaxLength = 71) {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new Error('commitMessagePattern requires at least one scope')
  }
  for (const scope of scopes) {
    if (typeof scope !== 'string' || !SCOPE_NAME.test(scope)) {
      throw new Error(`Invalid commit scope: ${String(scope)}`)
    }
  }
  if (!Number.isInteger(subjectMaxLength) || subjectMaxLength < 2) {
    throw new Error(`Invalid subjectMaxLength: ${String(subjectMaxLength)}`)
  }
  const maxInner = subjectMaxLength - 2
  return `^(${CONVENTIONAL_TYPES.join('|')})\\((${scopes.join('|')})\\)(!)?: ([^\\s.]|[^\\s][^\\n]{0,${maxInner}}[^\\s.])(\\n|$)`
}

function ghApi(args) {
  const result = spawnSync('gh', ['api', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0) {
    throw new Error(`gh api ${args.join(' ')} failed: ${(result.stderr || '').trim()}`)
  }
  return result.stdout
}

function reportStatus(repo, sha, context, state, description) {
  const bounded = description.slice(0, 140)
  ghApi([
    '--method',
    'POST',
    `repos/${repo}/statuses/${sha}`,
    '-f',
    `state=${state}`,
    '-f',
    `context=${context}`,
    '-f',
    `description=${bounded}`,
  ])
}

export function resolveScopesRef(eventName, { headSha = '', baseSha = '', baseRef = '' }) {
  if (eventName === 'pull_request' || eventName === 'merge_group') {
    if (!HEX_SHA.test(headSha)) {
      throw new Error(`Invalid commit SHA for reading scopes-file: ${headSha}`)
    }
    return headSha
  }
  if (eventName === 'pull_request_target' && baseRef.length > 0) {
    const normalized = baseRef.replace(/^refs\/heads\//u, '')
    if (!SAFE_GIT_REF.test(normalized) || normalized.endsWith('/')) {
      throw new Error(`Invalid base ref for reading scopes-file: ${baseRef}`)
    }
    return `refs/heads/${normalized}`
  }
  if (!HEX_SHA.test(baseSha)) {
    throw new Error(`Invalid commit SHA for reading scopes-file: ${baseSha}`)
  }
  return baseSha
}

export function resolveSubjectMaxLength(inputRaw, fileSubjectMaxLength) {
  const trimmed = String(inputRaw ?? '').trim()
  if (trimmed.length > 0 && trimmed !== '0') {
    if (!/^\d+$/u.test(trimmed)) {
      throw new Error(`Invalid subject-max-length: ${trimmed}`)
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (parsed < 2) {
      throw new Error(`Invalid subject-max-length: ${trimmed}`)
    }
    return parsed
  }
  return fileSubjectMaxLength ?? 71
}

export function parseScopesJson(text) {
  const parsed = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Commit scopes file must contain a JSON object')
  }
  if (!Array.isArray(parsed.scopes) || parsed.scopes.length === 0) {
    throw new Error('Commit scopes file must declare a non-empty "scopes" array')
  }
  const scopes = parsed.scopes.map((scope) => {
    if (typeof scope !== 'string' || !SCOPE_NAME.test(scope)) {
      throw new Error(`Invalid scope in scopes file: ${String(scope)}`)
    }
    return scope
  })
  let subjectMaxLength
  if (parsed.subjectMaxLength !== undefined) {
    if (!Number.isInteger(parsed.subjectMaxLength) || parsed.subjectMaxLength < 2) {
      throw new Error(`Invalid subjectMaxLength in scopes file: ${String(parsed.subjectMaxLength)}`)
    }
    subjectMaxLength = parsed.subjectMaxLength
  }
  return { scopes, subjectMaxLength }
}

export function parseScopesCsv(raw) {
  const scopes = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  for (const scope of scopes) {
    if (!SCOPE_NAME.test(scope)) {
      throw new Error(`Invalid scope in scopes input: ${scope}`)
    }
  }
  return scopes
}

export async function buildCommitlintConfig({
  scopes = [],
  scopeMode = 'optional',
  subjectMaxLength = 71,
  defaultIgnores = true,
}) {
  const effectiveMode = scopes.length > 0 ? 'enum' : scopeMode
  const rules = {
    'subject-case': [0],
    'subject-max-length': [2, 'always', subjectMaxLength],
  }
  const plugins = []

  if (effectiveMode === 'enum') {
    if (scopes.length === 0) {
      throw new Error('scope-mode=enum requires scopes or scopes-file')
    }
    rules['scope-empty'] = [2, 'never']
    rules['scope-enum'] = [2, 'always', scopes]
  } else if (effectiveMode === 'required-kebab') {
    rules['scope-empty'] = [2, 'never']
    rules['visorian/scope-kebab'] = [2, 'always']
    plugins.push({
      rules: {
        'visorian/scope-kebab': ({ scope }) => {
          const ok = typeof scope === 'string' && KEBAB_SCOPE.test(scope)
          return [ok, 'scope must use lowercase kebab-case']
        },
      },
    })
  } else if (effectiveMode !== 'optional') {
    throw new Error(`Unsupported scope-mode: ${effectiveMode}`)
  }

  return load({
    extends: [fileURLToPath(import.meta.resolve('@commitlint/config-conventional'))],
    rules,
    defaultIgnores,
    ...(plugins.length > 0 ? { plugins } : {}),
  })
}

export async function validateMessage(message, config, strictRegex = null) {
  const firstLine = message.split(/\r?\n/u, 1)[0] ?? ''
  const result = await lint(firstLine, config.rules, {
    defaultIgnores: config.defaultIgnores,
    parserOpts: config.parserPreset?.parserOpts ?? {},
    plugins: config.plugins,
  })
  const errors = result.errors.map((entry) => `${entry.name}: ${entry.message}`)
  if (strictRegex !== null && !strictRegex.test(firstLine)) {
    errors.push('ruleset-pattern: header does not match GitHub commit_message_pattern ruleset')
  }
  return { valid: errors.length === 0, errors, header: firstLine }
}

export async function evaluatePolicy(options) {
  const {
    eventName,
    prTitle = '',
    prNumber = '',
    queuedMessage = '',
    commits = [],
    scopes = [],
    scopeMode = 'optional',
    subjectMaxLength = 71,
    defaultIgnores = true,
    checkPrTitle = true,
    checkSquashSubject = false,
    checkCommits = false,
  } = options

  const config = await buildCommitlintConfig({
    scopes,
    scopeMode,
    subjectMaxLength,
    defaultIgnores,
  })
  const strictRegex =
    checkSquashSubject && scopes.length > 0
      ? new RegExp(commitMessagePattern(scopes, subjectMaxLength), 'u')
      : null

  const targets = []
  if (eventName === 'merge_group') {
    targets.push({ label: 'merge_group commit', message: queuedMessage, strict: strictRegex })
  } else {
    if (checkPrTitle || checkSquashSubject) {
      targets.push({ label: 'pull request title', message: prTitle, strict: strictRegex })
    }
    if (checkSquashSubject) {
      if (!/^\d+$/u.test(String(prNumber))) {
        throw new Error('check-squash-subject requires a numeric pull request number')
      }
      targets.push({
        label: 'squash commit subject',
        message: `${prTitle} (#${prNumber})`,
        strict: strictRegex,
      })
    }
    if (checkCommits) {
      for (const commit of commits) {
        targets.push({ label: `commit ${commit.sha.slice(0, 7)}`, message: commit.message, strict: null })
      }
    }
  }

  const failures = []
  for (const target of targets) {
    const verdict = await validateMessage(target.message, config, target.strict)
    if (!verdict.valid) {
      failures.push({ label: target.label, header: verdict.header, errors: verdict.errors })
    }
  }
  return { valid: failures.length === 0, checked: targets.length, failures }
}

async function main() {
  const env = process.env
  const eventName = env.EVENT_NAME ?? ''
  const repo = env.GITHUB_REPOSITORY ?? ''
  const headSha = env.HEAD_SHA ?? ''
  const baseSha = env.BASE_SHA ?? ''
  const baseRef = env.BASE_REF ?? ''
  const prNumber = env.PR_NUMBER ?? ''
  const prTitle = env.PR_TITLE ?? ''
  const prCommitCount = Number.parseInt(env.PR_COMMIT_COUNT || '0', 10)
  const queuedMessage = env.QUEUED_MESSAGE ?? ''
  const scopesInput = env.SCOPES ?? ''
  const scopesFile = env.SCOPES_FILE ?? ''
  const scopeMode = env.SCOPE_MODE || 'optional'
  const defaultIgnores = (env.DEFAULT_IGNORES || 'true') === 'true'
  const checkPrTitle = (env.CHECK_PR_TITLE || 'true') === 'true'
  const checkSquashSubject = (env.CHECK_SQUASH_SUBJECT || 'false') === 'true'
  const checkCommits = (env.CHECK_COMMITS || 'false') === 'true'
  const statusContext = env.STATUS_CONTEXT ?? ''

  const useStatus = statusContext.length > 0
  if (useStatus) {
    if (!HEX_SHA.test(headSha)) {
      throw new Error(`Invalid HEAD_SHA for status reporting: ${headSha}`)
    }
    reportStatus(repo, headSha, statusContext, 'pending', 'Validating commit policy')
  }

  let statusState = 'failure'
  let statusDescription = 'Pull request title or commits failed commit policy'

  try {
    let scopes = []
    let fileSubjectMaxLength
    if (scopesFile.length > 0) {
      if (!SAFE_REPO_PATH.test(scopesFile)) {
        throw new Error(`Invalid scopes-file path: ${scopesFile}`)
      }
      const scopesRef = resolveScopesRef(eventName, { headSha, baseSha, baseRef })
      const raw = ghApi([
        `repos/${repo}/contents/${scopesFile}?ref=${encodeURIComponent(scopesRef)}`,
        '-H',
        'Accept: application/vnd.github.raw',
      ])
      const loaded = parseScopesJson(raw)
      scopes = loaded.scopes
      fileSubjectMaxLength = loaded.subjectMaxLength
    } else if (scopesInput.length > 0) {
      scopes = parseScopesCsv(scopesInput)
    }
    const subjectMaxLength = resolveSubjectMaxLength(env.SUBJECT_MAX_LENGTH, fileSubjectMaxLength)

    let commits = []
    if (checkCommits && eventName !== 'merge_group') {
      if (!/^\d+$/u.test(prNumber)) {
        throw new Error('check-commits requires a numeric pull request number')
      }
      if (prCommitCount > MAX_PR_COMMITS) {
        throw new Error(
          `Pull request has ${prCommitCount} commits, exceeding GitHub API limit of ${MAX_PR_COMMITS}`,
        )
      }
      const rawCommits = ghApi([
        '--paginate',
        '--slurp',
        `repos/${repo}/pulls/${prNumber}/commits?per_page=100`,
      ])
      const pages = JSON.parse(rawCommits)
      commits = pages.flat().map((item) => ({
        sha: String(item.sha ?? ''),
        message: String(item.commit?.message ?? ''),
      }))
    }

    const outcome = await evaluatePolicy({
      eventName,
      prTitle,
      prNumber,
      queuedMessage,
      commits,
      scopes,
      scopeMode,
      subjectMaxLength,
      defaultIgnores,
      checkPrTitle,
      checkSquashSubject,
      checkCommits,
    })

    if (!outcome.valid) {
      for (const failure of outcome.failures) {
        console.error(`::error::${failure.label} (${failure.header}): ${failure.errors.join('; ')}`)
      }
      statusDescription =
        scopes.length > 0
          ? 'Pull request title and squash subject must be conventional commits with an approved scope'
          : 'Commit message or pull request title does not follow conventional commits'
      process.exitCode = 1
      return
    }

    console.log(`Validated ${outcome.checked} commit message(s) cleanly.`)
    statusState = 'success'
    statusDescription = 'Pull request title follows policy'
  } finally {
    if (useStatus) {
      reportStatus(repo, headSha, statusContext, statusState, statusDescription)
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
