"""Short names for the git refs being compared.

Results identify refs by a unique label, "<ref>@<sha8>", which is too long to
show everywhere, so each ref also gets a short name, shown in place of the
label, with a key from names to refs. A ref's name is:

1. its alias, if given (`ALIAS=REF`), else
2. the ref itself, if it's HEAD, a local branch without a "/", a tag, or
   <remote>/master or <remote>/main, else
3. refN, N being its position in the list of refs (1 is the baseline).
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Tuple

ALIAS = re.compile(r'[A-Za-z0-9][\w./-]{0,39}')
ALIAS_HELP = 'up to 40 letters, digits, ".", "_", "-" or "/", starting with a letter or digit'
_SPEC = re.compile(rf'({ALIAS.pattern})=(.+)')
_COMMIT = re.compile(r'[0-9a-f]{7,40}')
_REMOTE_MAIN = re.compile(r'[^/]+/(master|main)')


def parse_spec(spec: str) -> Tuple[str, Optional[str]]:
    """Split "ALIAS=REF" into (ref, alias); alias is None if not given."""
    match = _SPEC.fullmatch(spec.strip())
    return (match.group(2), match.group(1)) if match else (spec.strip(), None)


def keeps_name(repo: Path, ref: str) -> bool:
    """Whether a ref is recognisable enough to be its own name."""
    if ref == 'HEAD':
        return True
    if _COMMIT.fullmatch(ref):
        return False

    def exists(full_ref):
        return subprocess.run(
            ['git', '-C', str(repo), 'show-ref', '--verify', '--quiet', full_ref],
            check=False,
        ).returncode == 0

    return (
        ('/' not in ref and exists(f'refs/heads/{ref}'))
        or exists(f'refs/tags/{ref}')
        or bool(_REMOTE_MAIN.fullmatch(ref) and exists(f'refs/remotes/{ref}'))
    )


def assign_names(refs: List[dict], keeps: Callable[[str], bool]) -> None:
    """Set each ref dict's "name" from its "alias" and "ref"; check they're unique."""
    owners: Dict[str, str] = {}
    for i, ref in enumerate(refs):
        name = ref.get('alias') or (ref['ref'] if keeps(ref['ref']) else f'ref{i + 1}')
        if name in owners:
            raise ValueError(
                f"{owners[name]} and {ref['ref']} would both be called {name!r}: give one an alias"
            )
        owners[name] = ref['ref']
        ref['name'] = name


def _guess_keeps(ref: str) -> bool:
    """keeps_name() without git, for results recorded before refs had names."""
    if ref == 'HEAD':
        return True
    if _COMMIT.fullmatch(ref):
        return False
    return '/' not in ref or bool(_REMOTE_MAIN.fullmatch(ref))


def split_label(label: str) -> Tuple[str, str]:
    ref, _, sha = label.rpartition('@')
    return (ref, sha) if ref else (label, '')


def key(runs: Iterable[dict]) -> List[dict]:
    """One entry per label in the runs, in order: label, name, ref, sha, date, subject.

    Uses the names recorded in the results, else works them out from the labels.
    """
    entries: Dict[str, dict] = {}
    for run in runs:
        meta = run['meta']
        label = meta.get('label')
        if label is None or label in entries:
            continue
        ref, sha = split_label(label)
        entries[label] = {
            'label': label,
            'name': meta.get('name'),
            'ref': meta.get('ref') or ref,
            'sha': meta.get('sha') or sha,
            'date': meta.get('commitDate'),
            'subject': meta.get('commitSubject'),
        }
    unnamed = [e for e in entries.values() if not e['name']]
    if unnamed:
        taken = {e['name'] for e in entries.values() if e['name']}
        for i, entry in enumerate(entries.values()):
            if entry['name']:
                continue
            name = entry['ref'] if _guess_keeps(entry['ref']) else f'ref{i + 1}'
            entry['name'] = name if name not in taken else f'ref{i + 1}'
            taken.add(entry['name'])
    return list(entries.values())
