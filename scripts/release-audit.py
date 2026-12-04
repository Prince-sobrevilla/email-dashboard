"""Read-only release review. Never prints secret values or modifies Git/data."""
import argparse
import collections
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def git(*args, **kwargs):
    return subprocess.run(['git', *args], cwd=ROOT, check=True, capture_output=True, **kwargs).stdout


PATTERNS = {
    'google-secret': re.compile(rb'GOCSPX-[A-Za-z0-9_-]{20,}'),
    'google-access-token': re.compile(rb'ya29\.[A-Za-z0-9_-]{25,}'),
    'github-token': re.compile(rb'(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})'),
    'aws-access-key': re.compile(rb'(?:AKIA|ASIA)[A-Z0-9]{16}'),
    'private-key': re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'),
}
EMAIL = re.compile(rb'[A-Za-z0-9_.+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})')
PUBLIC_EMAIL_DOMAINS = {'example.com', 'example.net', 'example.org', 'example.test', 'example.invalid', 'gmail.example', 'mail.example', 'mail.test', 'test.test', 'test.com', 'localhost.test'}

# Human-reviewed exact lines: fake token/encryption and alias fixtures; generic UI placeholder.
# Any edit changes the digest and must be reviewed again. No broad domain/token exceptions.
REVIEWED_LINES = {
    'tests/Feature/CredentialEncryptionTest.php': {'dc0bc99b048319eea2ac58c1ef22842761dfa032dc333db6507bdc9a6640a3e7'},
    'tests/Feature/GoogleConnectionTest.php': {
        '79fd9ab675fabcfc4acd43b04ae92ab660ed1a6a5a985a28195b5618d0a46300',
        '03c33462520f0341ff5f49ca114dde9e15a2254acb04f9548f70df220dfde6e0',
        '09cf507f995e11f7bb59ededb4dc88ac561e1efc4ad10f52cacf911ed5707e99',
    },
    'resources/js/components/mail/mail-dialogs.tsx': {'c8aef9c8c7ce6119f502f919abafcc12dc2d88581197191880117ecfaae568ca'},
}


def reviewed(name, data, line):
    return hashlib.sha256(data.splitlines()[line - 1]).hexdigest() in REVIEWED_LINES.get(name, set())


def findings(data, secrets=()):
    hits = [(name, data.count(b'\n', 0, match.start()) + 1)
            for name, pattern in PATTERNS.items() for match in pattern.finditer(data)]
    hits += [('local-env-secret', data.count(b'\n', 0, data.index(value)) + 1)
             for value in secrets if value in data]
    return sorted(set(hits))


def env_secrets():
    values = []
    path = ROOT / '.env'
    if not path.exists():
        return values
    for line in path.read_bytes().splitlines():
        key, separator, value = line.partition(b'=')
        if separator and re.search(rb'(?:SECRET|PASSWORD|APP_KEY|APP_PREVIOUS_KEYS|GOOGLE_CLIENT_ID)', key):
            value = value.strip().strip(b'\'"')
            if len(value) >= 8 and b'${' not in value and value.lower() not in (b'your-password', b'your-client-secret'):
                values.append(value)
    return values


def self_test():
    assert findings(b'normal source') == []
    assert findings(b'x\n' + b'GOCSPX-' + b'A' * 25) == [('google-secret', 2)]
    assert findings(b'fake-value', [b'fake-value']) == [('local-env-secret', 1)]
    blocked = ['.env', '.env.production', 'nested/.env.backup', 'storage/framework/private_testing',
               'storage/logs/laravel.log', 'bootstrap/cache/config.php', 'database/private.sqlite',
               'public/storage/private.eml', 'docs/design/private.png', 'docs/HANDOFF.md',
               'docs/RELEASE_SAFETY_REPORT.md', 'app/client_secret_download.json', 'resources/mail.eml',
               'storage/framework/release-v0.1.0-review/README.md',
               'database/backup.sql', 'attachments/private.pdf', 'AGENTS.md']
    for path in blocked:
        assert subprocess.run(['git', 'check-ignore', '-q', '--no-index', path], cwd=ROOT).returncode == 0, path
    for path in ['.env.example', 'README.md', 'LICENSE', 'artisan', 'app/Models/User.php',
                 'composer.lock', 'package-lock.json', 'storage/logs/.gitignore', 'docs/INSTALLATION.md']:
        assert subprocess.run(['git', 'check-ignore', '-q', '--no-index', path], cwd=ROOT).returncode == 1, path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--history', action='store_true', help='Scan all local Git blobs, including unreachable checkpoint objects.')
    parser.add_argument('--manifest', type=Path, help='Write candidate paths/sizes/digests to a local ignored artifact.')
    args = parser.parse_args()
    self_test()
    paths = sorted(set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard').decode().strip('\0').split('\0')) - {''})
    secrets = env_secrets()
    manifest, hits, emails, binary = [], [], [], []
    for name in paths:
        path = ROOT / name
        if subprocess.run(['git', 'check-ignore', '-q', '--no-index', name], cwd=ROOT).returncode == 0:
            hits.append({'path': name, 'kind': 'ignored-path-was-force-added'})
            continue
        if path.is_symlink():
            hits.append({'path': name, 'kind': 'symlink-needs-review'})
            continue
        data = path.read_bytes()
        manifest.append({'path': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
        hits.extend({'path': name, 'kind': kind, 'line': line} for kind, line in findings(data, secrets)
                    if kind == 'local-env-secret' or not reviewed(name, data, line))
        try:
            data.decode('utf-8-sig')
        except UnicodeDecodeError:
            if name != 'public/favicon.ico':
                binary.append(name)
            continue
        if name not in ('composer.lock', 'package-lock.json'):
            for match in EMAIL.finditer(data):
                domain = match.group(1).decode().lower()
                if domain not in PUBLIC_EMAIL_DOMAINS and not domain.endswith(('.example', '.test', '.invalid')):
                    line = data.count(b'\n', 0, match.start()) + 1
                    if not reviewed(name, data, line):
                        emails.append({'path': name, 'line': line})
    report = {'candidate_files': len(manifest), 'candidate_bytes': sum(p['bytes'] for p in manifest),
              'candidate_findings': hits, 'email_locations_for_review': sorted({(e['path'], e['line']) for e in emails}),
              'binary_paths_for_review': binary, 'policy_self_test': 'passed',
              'tracked_files': len(git('ls-files', '-z').split(b'\0')) - 1,
              'branch_commits': int(git('rev-list', '--all', '--count').strip() or b'0')}
    if args.history:
        metadata = [line.split() for line in git('cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype) %(objectsize)').decode().splitlines()]
        counts = collections.Counter(row[1] for row in metadata)
        process = subprocess.Popen(['git', 'cat-file', '--batch'], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        historical = []
        reviewed_blobs = 0
        fixture_digests = {hashlib.sha256((ROOT / name).read_bytes()).digest(): name for name in REVIEWED_LINES}
        for oid, kind, _ in metadata:
            if kind != 'blob':
                continue
            process.stdin.write((oid + '\n').encode())
            process.stdin.flush()
            size = int(process.stdout.readline().split()[2])
            data = process.stdout.read(size)
            assert process.stdout.read(1) == b'\n'
            detected = findings(data, secrets)
            source = fixture_digests.get(hashlib.sha256(data).digest())
            if detected and source and all(kind != 'local-env-secret' and reviewed(source, data, line) for kind, line in detected):
                reviewed_blobs += 1
                continue
            if detected:
                historical.append({'object': oid, 'kinds': sorted({kind for kind, _ in detected})})
        process.stdin.close()
        assert process.wait() == 0
        report['git_objects'] = dict(counts)
        report['historical_findings'] = historical
        report['historical_reviewed_fixture_blobs'] = reviewed_blobs
        refs = git('for-each-ref', '--format=%(refname)').decode().splitlines()
        private_paths = set()
        for ref in refs:
            for name in git('ls-tree', '-r', '--name-only', ref).decode().splitlines():
                if name.startswith(('storage/', 'docs/design/', 'docs/verification/')) and not name.endswith('/.gitignore'):
                    private_paths.add(name)
        report['checkpoint_private_artifact_paths'] = len(private_paths)
        report['local_refs'] = refs
    if args.manifest:
        target = (ROOT / args.manifest).resolve()
        if ROOT not in target.parents or subprocess.run(['git', 'check-ignore', '-q', '--no-index', str(target.relative_to(ROOT))], cwd=ROOT).returncode != 0:
            raise SystemExit('Manifest must be written to an ignored path inside this workspace.')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2))
    return 1 if hits or emails or binary or report.get('historical_findings') else 0


if __name__ == '__main__':
    raise SystemExit(main())
