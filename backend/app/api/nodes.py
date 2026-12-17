# ─────────────────────────────────────────────────────────────────────────────
# nodes.py — CRUD for nodes (the locations that make up the network).
#
# Route prefix: /api/nodes  (this router has prefix="/nodes"; main.py mounts it
# under "/api", so the paths are /api/nodes...).
#
# Domain: a "node" is a location in the network — a Cable Landing Station (CLS),
# a PoP (point of presence), or a branching unit (an undersea split in a cable).
# Nodes are the vertices of the routing graph; "segments" (cable hops) connect
# them. Each node has an id, name, lat/lng, type, country, and optional
# capability metadata. IDs are normalised (e.g. upper-cased) on write via
# normalize_id.
#
# Endpoints:
#   GET    /api/nodes            — list all nodes.
#   POST   /api/nodes            — create a node.
#   PUT    /api/nodes/{node_id}  — patch a node.
#   DELETE /api/nodes/{node_id}  — delete a node.
#   POST   /api/nodes/fill-countries?apply=false|true — find nodes without a two-letter country code and propose one (apply=true saves them).
#   POST   /api/nodes/{node_id}/rename — change a node's code (id) and keep every link (preview first).
# ─────────────────────────────────────────────────────────────────────────────
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from .. import nda, node_countries, node_rename
from ..forecast.access import viewer_from_request
from ..models import Node, NodeUpdate
from ..data_loader import load_nodes, save_nodes, upsert_node
from ..id_utils import merge_validated, normalize_id

router = APIRouter(prefix="/nodes", tags=["nodes"])


@router.get("", response_model=list[Node])
def get_nodes(request: Request):
    """GET /api/nodes — list all nodes.

    Params: none.
    Response: a JSON array of Node objects (the full network location list).

    Auth: public read endpoint; no token required.
    """
    # Landings of InfraDev NDA cables are left out for anyone without InfraDev NDA (spec §32).
    return nda.visible_nodes(load_nodes(), nda.sees_nda(request))


@router.post("", response_model=Node, status_code=201)
def create_node(node: Node, request: Request):
    """POST /api/nodes — create a new node.

    Params: request body is a Node object (id, name, lat, lng, type, country,
    ...).
    Response: the created Node (HTTP 201). Returns HTTP 409 if the (normalised)
    id already exists.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    # Only InfraDev NDA can create a landing of an InfraDev NDA cable (spec §32).
    nda.require_nda_to_set(request, node.confidential)
    # Normalise the id (e.g. upper-case) before the uniqueness check so that
    # "sin1" and "SIN1" cannot both be created.
    node = node.model_copy(update={"id": normalize_id(node.id, "node")})
    nodes = load_nodes()
    if any(n.id == node.id for n in nodes):
        raise HTTPException(status_code=409, detail=f"Node '{node.id}' already exists")
    nodes.append(node)
    save_nodes(nodes)
    return node


@router.post("/fill-countries")
def fill_countries(request: Request, apply: bool = False):
    """POST /api/nodes/fill-countries — fill the two-letter country code of nodes that lack one.

    Params: apply (query, default false). False only PREVIEWS; true saves the proposed codes.
    Response: {applied, fixes: [{id, name, city, current, proposed, how}], unresolved: [{id, name, city, current}]}. Rule-based (see
    app/node_countries.py): a country written as a name, a lower-case code, the country of other nodes in the same city, or a country named
    in the node's own name or city. Nodes it cannot work out are listed as unresolved.

    Auth: a write, so the central guard needs the admin token (also for the preview). A confidential node is only looked at by someone with
    InfraDev NDA, so nobody changes a node they cannot see.
    """
    nodes = nda.visible_nodes(load_nodes(), nda.sees_nda(request))
    out = node_countries.suggest(nodes)
    by_id = {n.id: n for n in nodes}
    if apply:
        for f in out["fixes"]:
            upsert_node(by_id[f["id"]].model_copy(update={"country": f["proposed"]}))
    return {"applied": bool(apply), **out}


@router.put("/{node_id}", response_model=Node)
def update_node(node_id: str, updates: NodeUpdate, request: Request):
    """PUT /api/nodes/{node_id} — partially update a node.

    Params:
      - node_id (path): which node to update.
      - request body: a NodeUpdate with only the fields to change.
    Response: the updated Node. Returns HTTP 404 if the id is unknown, HTTP 422 if the merged
    record breaks a model rule.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    # Review finding #7: create_node() stores normalize_id(id) (upper-cased), so
    # the path id MUST be normalised the same way before comparing — otherwise a
    # node created as "SIN1" would 404 at PUT /api/nodes/sin1.
    node_id = normalize_id(node_id, "node")
    nodes = load_nodes()
    for i, node in enumerate(nodes):
        if node.id == node_id:
            # A confidential landing is InfraDev NDA's to see and change; so is making one confidential.
            changes = updates.model_dump(exclude_unset=True)
            nda.require_nda_to_set(request, node.confidential or bool(changes.get("confidential")))
            # Merge only supplied fields (omitted fields keep current values) and re-run the model's validators (422 on failure).
            updated = merge_validated(Node, node, changes)
            nodes[i] = updated
            save_nodes(nodes)
            return updated
    raise HTTPException(status_code=404, detail=f"Node '{node_id}' not found")


@router.delete("/{node_id}", status_code=204)
def delete_node(node_id: str, request: Request):
    """DELETE /api/nodes/{node_id} — delete a node.

    Params: node_id (path) — which node to remove. Note this does not cascade to
    segments that reference the node; that consistency is surfaced by the
    /api/health/checks integrity checks.
    Response: empty body, HTTP 204 on success. Returns HTTP 404 if unknown — and
    also for a confidential landing when the caller does not hold InfraDev NDA:
    a hidden landing does not exist for them (the same answer GET gives), so the
    delete neither happens nor confirms it exists.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    # Review finding #7: normalise the path id so DELETE matches the identity
    # create_node() stored (see update_node above).
    node_id = normalize_id(node_id, "node")
    nodes = load_nodes()
    target = next((n for n in nodes if n.id == node_id), None)
    nda.require_visible(request, target is not None and target.confidential, f"Node '{node_id}' not found")
    new_nodes = [n for n in nodes if n.id != node_id]
    # No rows removed => id did not exist.
    if len(new_nodes) == len(nodes):
        raise HTTPException(status_code=404, detail=f"Node '{node_id}' not found")
    save_nodes(new_nodes)


class NodeCodeChange(BaseModel):
    new_id: str
    #: True (the default) only reports what would change; send false to make the change.
    dry_run: bool = True
    #: Keep the old code as an alias that resolves to the node, so CRM text that still says it keeps matching.
    keep_old_as_alias: bool = True


@router.post("/{node_id}/rename")
def change_node_code(node_id: str, body: NodeCodeChange, request: Request):
    """POST /api/nodes/{node_id}/rename — change a node's code (its id) without breaking any link.

    Moves the node and every reference to it (cable segments, saved projects and forecast circuits, alias rules, Target Sites,
    interconnect rules, notes …) together, in one transaction; see app/node_rename.py for exactly what is and is not touched.

    Params: node_id (path) the current code; body {new_id, dry_run (default true), keep_old_as_alias (default true)}.
    Response: {old_id, new_id, node_name, applied, alias_added, changes: [{label, documents, references}], documents, references}.
    404 for an unknown node — and for a confidential one the caller cannot see; 409 if the new code is the same or already in use;
    422 if it is not a valid id.

    Auth: admin only (the guard in main.py gates writes; checked again here), and a confidential landing needs InfraDev NDA.
    """
    nda.require_admin(request)
    old = normalize_id(node_id, "node")
    target = next((n for n in load_nodes() if n.id == old), None)
    nda.require_visible(request, target is not None and target.confidential, f"Node '{old}' not found")
    nda.require_nda_to_set(request, target is not None and target.confidential)
    viewer = viewer_from_request(request)
    try:
        result = node_rename.change_code(old, body.new_id, apply=not body.dry_run, keep_old_as_alias=body.keep_old_as_alias,
                                         user=viewer.display or viewer.user or "admin")
    except node_rename.NodeCodeError as e:
        raise HTTPException(status_code=e.status, detail=str(e)) from e
    return result.as_dict()
