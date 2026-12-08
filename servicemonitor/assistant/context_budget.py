"""Bound model-visible evidence without changing retained source/review data."""
from collections import Counter
import json

from store import BudgetError


class ContextLimitError(BudgetError):
    pass


def request_budget(system, history, tools, max_output):
    # Deliberately conservative across tokenizers, including non-ASCII text.
    return len(json.dumps([system, history, tools], ensure_ascii=False).encode()) + 2048 + max_output


def inspection_context(source):
    """Keep exact evidence for a small sample; never call omitted links safe."""
    result = dict(source)
    for field, limit in [('paths', 150), ('script_blockers', 12), ('deployment_candidates', 20), ('submodules', 20)]:
        items = source.get(field, [])
        result[field] = items[:limit]
        result[field + '_count'] = len(items)
        result[field + '_omitted'] = max(0, len(items) - limit)
    links = source.get('symlinks', [])
    # Known failures first, then unresolved links, then safe evidence.
    ordered = sorted(links, key=lambda x: (x.get('status') == 'safe', x.get('status') == 'uninspected', len(x['path'])))
    result['symlinks'] = [{k: link[k] for k in ('path', 'sha', 'target', 'status', 'resolved', 'target_mode') if k in link}
                          for link in ordered[:12]]
    result['symlink_summary'] = dict(total=len(links), statuses=dict(Counter(x.get('status', 'uninspected') for x in links)),
                                     omitted=max(0, len(links)-12))
    result['evidence_note'] = ('Lists are bounded for model context; full inspection evidence is retained. '
                               'Omitted or uninspected links are not verified safe. Read specific files as needed; '
                               'never propose bulk deletion from this summary. Absence from a bounded list is not evidence '
                               'that a file is missing. Read the exact configured/requested path at this commit first.')
    return result
