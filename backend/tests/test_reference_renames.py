"""Reference-data renames: a node's id changes, everything else about it stays, and every cable that ended at it ends at the new id.
(The live database follows through a one-off migration in app/db.py; this checks the seed data the application and the tests load.)"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.data_loader import load_nodes, load_segments


def test_equinix_sydney_sy1_is_syeq_and_its_cables_are_attached():
    nodes = {n.id: n for n in load_nodes()}
    assert "EQ-SY1" not in nodes and "SYEQ" in nodes
    node = nodes["SYEQ"]
    assert (node.name, node.city, node.country, node.owner, node.type.value) == ("Equinix SY1 Sydney", "Sydney", "AU", "Equinix", "secondary_pop")
    ends = {s.id: (s.start_node_id, s.end_node_id) for s in load_segments() if "SYEQ" in (s.start_node_id, s.end_node_id)}
    assert ends == {"EQ_AU_SY01": ("SYEQ", "SYD2"), "EQ_AU_SY04": ("EQ-SY4", "SYEQ")}
    assert not [s for s in load_segments() if "EQ-SY1" in (s.start_node_id, s.end_node_id)]


def test_the_live_database_gets_the_rename_as_a_migration():
    src = (Path(__file__).resolve().parents[1] / "app" / "db.py").read_text()
    assert "_once(cur, 'm065', _run_migration_065)" in src
