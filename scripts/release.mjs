// Prepare a release: compute the next SemVer version from the last vX.Y.Z tag and
// update the version files of this repo. Committing and tagging is up to the caller.
// Usage: node scripts/release.mjs <auto|patch|minor|major>   (prints the version)
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const bump = process.argv[2] ?? 'auto'
if (!['auto', 'patch', 'minor', 'major'].includes(bump)) {
  throw new Error(`unknown bump "${bump}"`)
}

const lastTag = git('tag', '--list', 'v*', '--merged', 'HEAD', '--sort=-v:refname')
  .split('\n')
  .find((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
if (!lastTag) throw new Error('no vX.Y.Z tag found to count from')

const commits = git('log', `${lastTag}..HEAD`, '--no-merges', '--format=%s%n%b%x00')
  .split('\0')
  .map((commit) => commit.trim())
  .filter(Boolean)
if (commits.length === 0) throw new Error(`no commits since ${lastTag}`)

let [major, minor, patch] = lastTag.slice(1).split('.').map(Number)
let level = bump
if (level === 'auto') {
  const breaking = commits.some((c) => /^\w+(\([^)]*\))?!:|^BREAKING CHANGE:/m.test(c))
  const feature = commits.some((c) => /^feat(\([^)]*\))?!?:/.test(c))
  // Below 1.0.0 a breaking change bumps the minor version; 1.0.0 is a manual step.
  level = breaking && major > 0 ? 'major' : breaking || feature ? 'minor' : 'patch'
}
if (level === 'major') [major, minor, patch] = [major + 1, 0, 0]
else if (level === 'minor') [minor, patch] = [minor + 1, 0]
else patch += 1
const version = `${major}.${minor}.${patch}`

const edit = (file, change) => {
  if (existsSync(file)) writeFileSync(file, change(readFileSync(file, 'utf8')))
}
const editJson = (file, change) =>
  edit(file, (text) => {
    const data = JSON.parse(text)
    change(data)
    return `${JSON.stringify(data, null, 2)}\n`
  })

// Apps with an in-app changelog (public/changelog.json) carry the version in files.
if (existsSync('public/changelog.json')) {
  const date = new Date().toISOString().slice(0, 10)
  const changelog = readFileSync('CHANGELOG.md', 'utf8')
  const unreleased = changelog.match(/^## Unreleased\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
  const bullets = (text) =>
    text.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2))
  // "## Unreleased" may hold English bullets and, below "### de", German ones.
  const [english, german] = (unreleased?.[1] ?? '').split(/^### de$/m)
  let en = bullets(english)
  if (en.length === 0) {
    // Without written notes only user-facing commits are listed, without their prefix.
    en = commits
      .map((c) => c.split('\n')[0].replace(/\s*\[skip ci\]/, ''))
      .filter((subject) => !/^(chore|ci|build|test|docs|refactor)(\([^)]*\))?!?:/.test(subject))
      .filter((subject) => !/^(fix\(deps\)|Update |Merge )/.test(subject))
      .map((subject) => subject.replace(/^(feat|fix|perf)(\([^)]*\))?!?:\s*/, ''))
  }
  let de = german ? bullets(german) : en
  if (en.length === 0) {
    en = ['Updates under the hood for security and stability.']
    if (!german) de = ['Technische Aktualisierungen für Sicherheit und Stabilität.']
  }

  const germanBlock = german ? `\n### de\n\n${de.map((l) => `- ${l}`).join('\n')}\n` : ''
  const section = `## ${version} - ${date}\n\n${en.map((l) => `- ${l}`).join('\n')}\n${germanBlock}\n`
  writeFileSync(
    'CHANGELOG.md',
    unreleased
      ? changelog.replace(unreleased[0], () => section)
      : changelog.replace(/^## /m, () => `${section}## `),
  )

  editJson('public/changelog.json', (data) => {
    data.latestVersion = version
    data.releases = [{ version, date, changes: { en, de } }]
  })
  editJson('package.json', (data) => {
    data.version = version
  })
  editJson('package-lock.json', (data) => {
    data.version = version
    data.packages[''].version = version
  })
  edit('nuxt.config.ts', (text) =>
    text.replace(/(npm_package_version \?\? ')[\d.]+(')/, `$1${version}$2`))
  edit('public/sw.js', (text) => text.replace(/(-v)\d+\.\d+\.\d+(')/g, `$1${version}$2`))
}

console.log(version)
