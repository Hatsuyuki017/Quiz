"""Storage and request limits of the cloud research worker, in one place and without the
storage code: the host (service.mjs) runs `python3 research_limits.py --limits` once at start,
which validates the configuration and prints the limits it must apply in front of the worker."""
import json
import os
import sys

MIB = 1 << 20
# One attachment is decrypted and served by a single process, so it must fit the 52 MiB response
# cap and the 256 MiB address-space limit below. Larger values are lowered to this ceiling.
FILE_CEILING = 48 * MIB


SETTINGS = {  # key: (variable, default, lowest, highest, unit)
    'file': ('OMNI_RESEARCH_FILE_MIB', 16 * MIB, MIB, FILE_CEILING, MIB),
    'account': ('OMNI_RESEARCH_ACCOUNT_MIB', 32 * MIB, MIB, 1 << 40, MIB),
    'files': ('OMNI_RESEARCH_ACCOUNT_FILES', 512, 1, 100000, 1),
    'site': ('OMNI_RESEARCH_SITE_MIB', 256 * MIB, MIB, 1 << 44, MIB),
    'reserve': ('OMNI_RESEARCH_RESERVE_MIB', 128 * MIB, 16 * MIB, 1 << 40, MIB),
}


def configured(env):
    """Storage limits from the environment. Unset, empty or invalid values keep the defaults,
    which are the long-standing production limits; out-of-range values are clamped.
    The host checks the same variables with `validate` before it starts, so in production
    a value is either used as written or the service does not start."""
    def read(name, default, low, high, unit):
        raw = (env.get(name) or '').strip()
        if not raw.isdigit() or int(raw) == 0:
            return default
        return max(low, min(high, int(raw) * unit))
    return {key: read(*setting) for key, setting in SETTINGS.items()}


def validate(env):
    """Problems with the configured limits, in words for the operator (empty when all are usable)."""
    problems = []
    for name, default, low, high, unit in SETTINGS.values():
        raw = env.get(name)
        if raw is None or raw.strip() == '':
            continue
        if not raw.strip().isdigit() or int(raw) == 0:
            problems.append(f'{name}={raw!r} is not a positive whole number')
        elif not low <= int(raw) * unit <= high:
            problems.append(f'{name}={raw} is outside {low // unit}..{high // unit}')
    if not problems:
        limits = configured(env)
        if limits['file'] > limits['account']:
            problems.append('OMNI_RESEARCH_FILE_MIB is larger than OMNI_RESEARCH_ACCOUNT_MIB')
        if limits['account'] > limits['site']:
            problems.append('OMNI_RESEARCH_ACCOUNT_MIB is larger than OMNI_RESEARCH_SITE_MIB')
    return problems


def limits_report(env):
    """The limits the host must apply in front of this worker. One place decides them."""
    limits = configured(env)
    return {'body': BODY_LIMIT, 'archive': BACKUP_LIMIT, 'volume': VOLUME_BYTES,
            'file': limits['file'], 'account': limits['account'], 'files': limits['files'],
            'site': limits['site'], 'reserve': limits['reserve'], 'database': DB_LIMIT}


LIMITS = configured(os.environ)
# Bytes per request: 16 MiB for JSON and upload chunks (one chunk is at most 4 MiB); 52 MiB for one
# backup file each way. A larger library is exported as several backup files (volumes), so this
# limit never depends on the account quota. The host reads these from `--limits`.
BODY_LIMIT, BACKUP_LIMIT = 16 * MIB, 52 * MIB
# One backup file must pass the same request limit on the way in as on the way out.
VOLUME_BYTES = BACKUP_LIMIT - MIB
FILE_LIMIT = LIMITS['file']
DB_LIMIT, FILES_LIMIT, SITE_LIMIT = 16 * MIB, LIMITS['account'], LIMITS['site']
MAX_ITEMS, MAX_FILES = 2048, LIMITS['files']
RESERVE = LIMITS['reserve']


if __name__ == '__main__' and sys.argv[1:] == ['--limits']:
    problems = validate(os.environ)
    if problems:
        sys.stderr.write('Invalid research storage configuration: ' + '; '.join(problems) + '\n')
        sys.exit(2)
    sys.stdout.write(json.dumps(limits_report(os.environ)) + '\n')
