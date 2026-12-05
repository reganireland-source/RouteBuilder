# ─────────────────────────────────────────────────────────────────────────────
# rules.py — CRUD for interconnect rules (per-node handoff restrictions).
#
# Route prefix: /api/rules  (this router has prefix="/rules"; main.py mounts it
# under "/api", so the paths are /api/rules...).
#
# Domain: an "interconnect rule" describes which cable systems are allowed to
# hand off to each other at a given node — i.e. at this location, can traffic on
# system A cross over to system B? The route-search pathfinder consults these
# rules so it never builds a path that switches systems where that isn't
# permitted. Each InterconnectRule is keyed by node_id (one rule record per
# node).
#
# Endpoints:
#   GET    /api/rules            — list all interconnect rules.
#   POST   /api/rules            — create a rule for a node.
#   PUT    /api/rules/{node_id}  — patch a node's rule.
#   DELETE /api/rules/{node_id}  — delete a node's rule.
# ─────────────────────────────────────────────────────────────────────────────
from fastapi import APIRouter, HTTPException, Request
from .. import nda
from ..models import InterconnectRule, InterconnectRuleUpdate
from ..data_loader import load_nodes, load_rules, load_segments, load_systems, save_rules

router = APIRouter(prefix="/rules", tags=["rules"])


def _on_hidden_node(node_id: str, nodes: list) -> bool:
    """Whether a rule's node_id is an InfraDev NDA landing (ids compared stripped and upper-cased)."""
    return str(node_id).strip().upper() in nda.hidden_node_keys(nodes)


@router.get("", response_model=list[InterconnectRule])
def get_rules(request: Request):
    """GET /api/rules — list all interconnect rules.

    Params: none.
    Response: a JSON array of InterconnectRule objects (each keyed by node_id).

    InfraDev NDA: for a viewer without InfraDev NDA, rules on a confidential
    landing are left out, and on any other node the disallowed/allowed pairs that
    name a confidential cable (and handoff segments of one) are taken out.

    Auth: public read endpoint; no token required.
    """
    return nda.visible_rules(load_rules(), load_nodes(), load_segments(), load_systems(), nda.sees_nda(request))


@router.post("", response_model=InterconnectRule, status_code=201)
def create_rule(rule: InterconnectRule):
    """POST /api/rules — create an interconnect rule for a node.

    Params: request body is an InterconnectRule (includes its node_id).
    Response: the created InterconnectRule (HTTP 201). Returns HTTP 409 if a
    rule for that node_id already exists (one rule per node).

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    rules = load_rules()
    # node_id is the unique key: at most one rule record per node.
    if any(r.node_id == rule.node_id for r in rules):
        raise HTTPException(status_code=409, detail=f"Rule for node '{rule.node_id}' already exists")
    rules.append(rule)
    save_rules(rules)
    return rule


@router.put("/{node_id}", response_model=InterconnectRule)
def update_rule(node_id: str, updates: InterconnectRuleUpdate, request: Request = None):  # type: ignore[assignment]
    """PUT /api/rules/{node_id} — partially update a node's interconnect rule.

    Params:
      - node_id (path): which node's rule to update.
      - request body: an InterconnectRuleUpdate with only the fields to change.
    Response: the updated InterconnectRule. Returns HTTP 404 if no rule exists
    for that node_id — and also for a rule on an InfraDev NDA landing when the
    caller does not hold InfraDev NDA (GET leaves it out). A caller without
    InfraDev NDA never saw the pairs that name a confidential cable, so a list
    they send replaces only what they saw: those pairs are kept.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    rules = load_rules()
    nodes, segments, systems = load_nodes(), load_segments(), load_systems()
    allowed = request is not None and nda.sees_nda(request)
    nda.require_visible(request, _on_hidden_node(node_id, nodes), f"Rule for node '{node_id}' not found")
    for i, r in enumerate(rules):
        if r.node_id == node_id:
            # Merge only supplied fields onto the existing rule.
            changes = updates.model_dump(exclude_unset=True)
            updated = InterconnectRule.model_validate({**r.model_dump(), **changes})
            if not allowed:
                # Put back what this caller was never shown: a list they sent replaces only the entries they could see.
                hidden = nda.hidden_rule_entries(r, segments, systems)
                updated = updated.model_copy(update={k: [*getattr(updated, k), *hidden[k]] for k in changes if k in hidden})
            rules[i] = updated
            save_rules(rules)
            return nda.visible_rules([updated], nodes, segments, systems, allowed)[0]
    raise HTTPException(status_code=404, detail=f"Rule for node '{node_id}' not found")


@router.delete("/{node_id}", status_code=204)
def delete_rule(node_id: str, request: Request = None):  # type: ignore[assignment]
    """DELETE /api/rules/{node_id} — delete a node's interconnect rule.

    Params: node_id (path) — which node's rule to remove.
    Response: empty body, HTTP 204 on success. Returns HTTP 404 if no rule
    exists for that node_id, and also for a rule on an InfraDev NDA landing when
    the caller does not hold InfraDev NDA (GET leaves it out).

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    nda.require_visible(request, _on_hidden_node(node_id, load_nodes()), f"Rule for node '{node_id}' not found")
    rules = load_rules()
    new_rules = [r for r in rules if r.node_id != node_id]
    # No rows removed => node_id had no rule.
    if len(new_rules) == len(rules):
        raise HTTPException(status_code=404, detail=f"Rule for node '{node_id}' not found")
    save_rules(new_rules)
