import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit


ROLES = {
    'web': 'AI_JUDGE_WEB_DATABASE_URL',
    'worker': 'AI_JUDGE_WORKER_DATABASE_URL',
    'reconciliation': 'AI_JUDGE_RECONCILIATION_DATABASE_URL',
    'audit': 'AI_JUDGE_STAGING_AUDIT_DATABASE_URL',
}
RETENTION_VARIABLE = 'AI_JUDGE_STAGING_RETENTION_DATABASE_URL'


def openssl(executable, *arguments):
    subprocess.run([executable, *arguments], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def issue(executable, private, directory, name):
    issuer_key = private / (name + '-issuer.key')
    request = private / (name + '.csr')
    usage = private / 'client-extensions.ini'
    usage.write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n')
    openssl(executable, 'req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-sha256', '-days', '45',
            '-subj', '/CN=Judgefight ' + name + ' issuer', '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
            '-addext', 'keyUsage=critical,keyCertSign', '-keyout', str(issuer_key), '-out', str(directory / 'issuer.pem'))
    openssl(executable, 'req', '-new', '-newkey', 'rsa:2048', '-noenc', '-sha256', '-subj', '/CN=' + name,
            '-keyout', str(directory / 'key.pem'), '-out', str(request))
    openssl(executable, 'x509', '-req', '-in', str(request), '-CA', str(directory / 'issuer.pem'), '-CAkey', str(issuer_key),
            '-CAserial', str(private / (name + '.srl')), '-CAcreateserial', '-sha256', '-days', '30',
            '-extfile', str(usage), '-out', str(directory / 'cert.pem'))


def connection_lines(path, retention_env=None):
    result = {}
    files = {role: (name, path) for role, name in ROLES.items()}
    if retention_env is not None:
        files['retention'] = (RETENTION_VARIABLE, retention_env)
    for role, (name, source) in files.items():
        matches = [line.partition('=')[2] for line in source.read_text(encoding='utf-8').splitlines() if line.startswith(name + '=')]
        if len(matches) != 1:
            raise ValueError('Expected one database setting for the ' + role + ' service.')
        parts = urlsplit(matches[0])
        if (parts.scheme != 'postgresql' or parts.hostname != 'db' or parts.port != 5432 or
                parts.username != 'ajstage_' + role or not re.fullmatch('[a-f0-9]{64}', parts.password or '') or
                parts.path != '/ai_judge_staging' or parts.fragment or
                parse_qs(parts.query) != {'sslmode': ['verify-full'], 'sslrootcert': ['/run/ai-judge/db.crt']}):
            raise ValueError('Invalid database setting for the ' + role + ' service.')
        base = '/run/ai-judge/db-clients/ajstage_' + role
        query = parts.query + '&' + urlencode({'sslcert': base + '/cert.pem', 'sslkey': base + '/key.pem'})
        result[role] = name + '=' + urlunsplit(parts._replace(query=query)) + '\n'
    return result


def prepare(target, connections, executable, previous=None, rotate=None, retention_env=None):
    if target.exists() or target.is_symlink() or bool(previous) != bool(rotate):
        raise ValueError('Use a new output directory, and provide both rotation options together.')
    settings = connection_lines(connections, retention_env)
    if rotate is not None and rotate not in settings:
        raise ValueError('The requested service is not present in the configuration.')
    if previous is not None and (previous / 'clients/ajstage_retention').exists() and retention_env is None:
        raise ValueError('Supply --retention-env to preserve the existing retention identity.')
    with TemporaryDirectory(prefix='.judge-db-identity-', dir=target.parent) as scratch:
        work = Path(scratch)
        bundle = work / 'bundle'
        (bundle / 'trust').mkdir(mode=0o755, parents=True)
        (bundle / 'connection').mkdir(mode=0o700)
        issuers = []
        for role in settings:
            name = 'ajstage_' + role
            directory = bundle / 'clients' / name
            directory.mkdir(mode=0o700, parents=True)
            if previous is None or rotate == role:
                issue(executable, work, directory, name)
            else:
                for filename in ('issuer.pem', 'cert.pem', 'key.pem'):
                    source = previous / 'clients' / name / filename
                    if source.is_symlink() or not source.is_file():
                        raise ValueError('The current bundle is incomplete for the ' + role + ' service.')
                    shutil.copyfile(source, directory / filename)
            openssl(executable, 'verify', '-purpose', 'sslclient', '-CAfile', str(directory / 'issuer.pem'),
                    str(directory / 'cert.pem'))
            (directory / 'key.pem').chmod(0o600)
            issuers.append((directory / 'issuer.pem').read_bytes())
            (bundle / 'connection' / (role + '.env')).write_text(settings[role], encoding='utf-8', newline='\n')
        (bundle / 'connection' / 'migration.env').write_text(''.join(settings.values()), encoding='utf-8', newline='\n')
        trust = bundle / 'trust' / 'ca.pem'
        trust.write_bytes(b''.join(issuers))
        trust.parent.chmod(0o755)
        trust.chmod(0o644)
        bundle.rename(target)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--connections', type=Path, required=True)
    parser.add_argument('--openssl', default='openssl')
    parser.add_argument('--from-bundle', type=Path)
    parser.add_argument('--rotate', choices=(*ROLES, 'retention'))
    parser.add_argument('--retention-env', type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    prepare(args.output, args.connections, args.openssl, args.from_bundle, args.rotate, args.retention_env)
    roles = (*ROLES, 'retention') if args.retention_env else ROLES
    print('Generated isolated service credentials for: ' + (args.rotate or ', '.join(roles)))


if __name__ == '__main__':
    main()
