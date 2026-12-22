# public-workflows

Shared Renovate preset and reusable workflows (`bun-security-fixes.yml`, `workflow-lint.yml`, and `commitlint.yml`) for visorian's public repositories. Public repositories reference only this repository.

## Release Please

Call [release-please.yml](.github/workflows/release-please.yml) on pushes to the default branch. Pin the caller to a full commit SHA. Keep the push filters, concurrency group, `release-please-config.json`, `.release-please-manifest.json` and `CHANGELOG.md` in the project.

Pass the release App's client ID as `app-client-id` and its private key as the named secret `RELEASE_APP_PRIVATE_KEY`. The job needs no caller token permissions. The App needs write access to contents, issues and pull requests in the caller. It opens a version PR with a changelog based on conventional commits.

- Set `create-release: true` when merging the version PR should create the tag and GitHub release.
- Set `create-release: false` when a separate publisher must verify the commit before creating a tag. Run the PR job only when no merged release awaits publication.

For gated publication, call [release-candidate.yml](.github/workflows/release-candidate.yml) first with read access to contents and pull requests. Supply the bot login in `expected-author`, the exact PR branch in `expected-head` and a `title-pattern` such as `chore(release): release v{version}`. One merged PR with the pending label selects the merge commit. The job checks the title against the stable version in that commit's manifest. Multiple candidates fail the job.

Use the outputs `sha`, `version`, `tag` and `pull-request` only when `pending` equals `'true'`. Check and publish that exact SHA even on retries. Project-specific tests, approvals, signing and artifact uploads stay in the caller.

[release-policy.json](release-policy.json) lists the supported release types, title patterns, changelog location and tag convention. Conspectus reads this policy from the default branch. The version manifest and package settings belong to each project.

## Renovate preset

A public repository's `renovate.json` extends [`default.json`](default.json) and adds only the rules no other repository needs:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["local>visorian/public-workflows"]
}
```

- Updates arrive weekly, once a release is 7 days old. Security fixes from Dependabot alerts skip both the schedule and the age.
- Bun dependencies raise in-range updates too (`rangeStrategy: bump`), since the bun manager reads no locked versions. Renovate groups minor and patch updates by default. It opens a separate pull request for `@visorian/code-standards` so other updates cannot hold it up. Major updates still need approval on the Dependency Dashboard. Lockfile maintenance runs weekly.
- Bun follows the release nixpkgs-unstable ships, looked up through Repology. `packageManager`, an exact `engines.bun` and `ARG BUN_VERSION=` in Dockerfiles move together in one pull request, and a Dockerfile takes its `oven/bun` tag from that argument. Repology has no release dates, so nixpkgs packaging is the delay instead of the release age.
- GitHub Actions are pinned by digest, and actions and non-major image updates share one pull request. That includes the callers' pin of the bun security fixes workflow below. Major container image updates open separately after approval on the Dependency Dashboard.
- Pull request bodies carry no Mend merge confidence badges. Their image URLs would send package names and versions to developer.mend.io, so the preset lists `config:recommended`'s parts without that one.
- `@visorian/*` packages skip the release age and the weekly schedule, so a new code-standards release arrives at the next Renovate run. Each consuming repository also lists them in `minimumReleaseAgeExcludes` in `bunfig.toml`, or bun refuses to install the fresh version.

Each bun repository also needs a `bunfig.toml` with the same 7 days, because Renovate's release age only covers the versions it proposes, not what bun resolves around them or what someone installs by hand:

```toml
[install]
minimumReleaseAge = 604800
minimumReleaseAgeExcludes = ["@visorian/code-standards"]
```

A fresh security fix that Renovate proposes then fails to install. Add its exact `name@version` to `minimumReleaseAgeExcludes` on that pull request's branch. Every workflow reads bun's version from `packageManager` with `bun-version-file: package.json`.

## Bun security fixes

[`bun-security-fixes.yml`](.github/workflows/bun-security-fixes.yml) runs `bun audit fix` against the default branch and keeps one pull request, `security-fixes/bun`, with the result. Renovate never sees these advisories. GitHub's dependency graph doesn't read `bun.lock`, so an advisory in a transitive package raises no Dependabot alert.

- Fixed versions skip the 7-day `minimumReleaseAge` in the caller's `bunfig.toml`. A fresh package that a fix newly needs doesn't, so the run fails and its log names that package. Add its exact `name@version` to `minimumReleaseAgeExcludes`.
- The workflow applies only fixes inside the declared ranges, plus bumps of exact pins in `package.json`. An advisory "blocked by a dependent's range" needs an update of its parent package, which Renovate proposes.
- Each run rebuilds the pull request on the latest default branch and closes it once nothing is left to fix. While the pull request is open, the workflow leaves the branch alone after anyone else pushes to it. A branch left over from a merged or closed pull request gets rebuilt.
- The run fails while an advisory at or above `audit-level` has no fix.
- The audit job runs bun without any secret. Only the pull request job holds the App token, and it executes no repository code. It commits through the API, so GitHub signs the commit.
- Both jobs take about 10 seconds and run on the 1-core `ubuntu-slim` runner.

Add this as `.github/workflows/security-fixes.yml`, with the current commit of this repository's `main` in place of `<commit>`:

```yaml
name: Security fixes

on:
  schedule:
    - cron: "17 */12 * * *"
  push:
    branches:
      - main
    paths:
      - bun.lock
  workflow_dispatch:

permissions: {}

jobs:
  bun:
    name: Bun
    permissions:
      contents: read
      pull-requests: read
    uses: visorian/public-workflows/.github/workflows/bun-security-fixes.yml@<commit> # main
    with:
      app-client-id: ${{ vars.DEPENDENCY_UPDATES_APP_CLIENT_ID }}
    secrets:
      app-private-key: ${{ secrets.DEPENDENCY_UPDATES_APP_PRIVATE_KEY }}
```

Callers pin a commit, as the repositories' workflow policies require. Renovate moves the pin to the newest commit on `main` in each repository's weekly actions pull request.

| Input | Default | |
| --- | --- | --- |
| `app-client-id` | | Client ID of the App that opens the pull request; required unless `dry-run` |
| `audit-level` | `high` | Lowest severity of a remaining advisory that fails the run |
| `dry-run` | `false` | Report the fixes without opening a pull request |
| `runs-on` | `ubuntu-slim` | Runner label for both jobs |
| `working-directory` | `.` | Directory that holds `package.json` and `bun.lock` |

The secret `app-private-key` is the private key of an App with read and write access to contents and pull requests. Pull requests opened with `GITHUB_TOKEN` would need someone to approve their checks first.

Bun comes from `packageManager` in `package.json`, and `bun audit fix` needs 1.4.0 or later.

[`test.yml`](.github/workflows/test.yml) runs the workflow in dry-run mode against [`test/fixture`](test/fixture), which locks a lodash version with a known advisory. Running it manually with `dry-run` off opens a real pull request against this repository.

## Workflow lint

[`workflow-lint.yml`](.github/workflows/workflow-lint.yml) runs `arbitre` (`--profile correctness`, digest-pinned `ghcr.io/jdx/arbitre` with `--network=none` and a read-only mount, excluding the four rules covered by `zizmor`) alongside `zizmor` (`--offline --persona=regular`) for workflow security audits.

```yaml
name: Workflow lint

on:
  pull_request:
    paths:
      - .github/**
  push:
    branches:
      - main
    paths:
      - .github/**

permissions: {}

concurrency:
  group: workflow-lint-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true

jobs:
  lint:
    permissions:
      contents: read
    uses: visorian/public-workflows/.github/workflows/workflow-lint.yml@<commit> # main
```

| Input | Default | Purpose |
| --- | --- | --- |
| `ref` | `""` | Commit or ref to check |

## Commitlint

[`commitlint.yml`](.github/workflows/commitlint.yml) validates pull request titles and commits through `$/.github/actions/commitlint` without checking out or executing caller code. It requires only read permissions (`contents: read`, `pull-requests: read`).

```yaml
name: Commitlint

on:
  pull_request:
    types: [opened, edited, reopened, synchronize]

permissions: {}

concurrency:
  group: commitlint-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true

jobs:
  commitlint:
    permissions:
      contents: read
      pull-requests: read
    uses: visorian/public-workflows/.github/workflows/commitlint.yml@<commit> # main
    with:
      scopes-file: .github/commit-scopes.json
```

| Input | Default | Purpose |
| --- | --- | --- |
| `scopes-file` | `""` | Data-only JSON path (`{ "scopes": [...], "subjectMaxLength": 71 }`) read via GitHub API from PR head (`pull_request`), queued commit (`merge_group`), or protected base branch (`pull_request_target`) |
| `scope-mode` | `optional` | `optional` or `required-kebab` when `scopes-file` is not set |
| `default-ignores` | `true` | Keep commitlint's built-in merge/revert ignores |
| `check-commits` | `false` | Validate every commit header on `pull_request` (fails closed over 250 commits) |
