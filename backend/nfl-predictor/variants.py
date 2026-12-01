"""Every model version that can be run, and the one that makes the picks.

To roll back, set ACTIVE to an earlier model and deploy. Record the reason in MODEL_LOG.md.
Saved picks never change. The other models are scored on the same games but never affect a pick.
"""
MODELS = {
    'elo-1.4': (),
    'elo-1.5': ('clinch', 'injuries', 'qb_form', 'age', 'workload'),
    'elo-1.6': ('clinch', 'injuries'),
}
ACTIVE = 'elo-1.6'


def uses(factor: str, name: str | None = None) -> bool:
    return factor in MODELS[name or ACTIVE]


def extra(effects: dict, name: str | None = None) -> dict:
    """Keep only the team effects this model uses."""
    return {k: v for k, v in effects.items() if uses(k, name)}
