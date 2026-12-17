#!/usr/bin/env python3
"""Write the simulated Future Build Capacity as a CSV you can upload (Reference Data → Future builds → Upload file).

    python3 backend/scripts/make_future_builds_csv.py [output.csv]

The rows are the same ones "Load simulated demand" seeds (app/forecast/sample_builds.py): owned, consortium and IRU wet segments, 200G to 2T,
spread over the next four quarters, with about half part-reserved. The upload reads the first four columns (Segment, Build Capacity, Amount
Reserved, Timeframe; capacity in Tbps). The extra columns (Cable, Ownership, Route, Size) are only there so you can see which segment each row
is; the upload ignores them. Segment ids come from the loaded network (backend/data), so they must exist in the network you upload to.
"""
import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.data_loader import load_nodes, load_segments, load_systems  # noqa: E402
from app.forecast import sample_builds  # noqa: E402


def main(out: Path) -> int:
    segs, systems, nodes = load_segments(), load_systems(), {n.id: n for n in load_nodes()}
    by_id = {s.id: s for s in segs}
    sys_name = {s.id: s.name for s in systems}
    rows = sample_builds.simulated_builds(segs, systems)
    with open(out, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Segment", "Build Capacity", "Amount Reserved", "Timeframe", "Cable", "Ownership", "Route", "Size"])
        for b in rows:
            s = by_id[b.segment_id]
            a, z = nodes.get(s.start_node_id), nodes.get(s.end_node_id)
            place = lambda n, fallback: (n.city or n.name or fallback) if n else fallback        # noqa: E731
            route = f"{place(a, s.start_node_id)} to {place(z, s.end_node_id)}"
            w.writerow([b.segment_id, b.build_capacity_t, b.reserved_capacity_t, b.timeframe, sys_name.get(s.system_id, s.system_id),
                        str(getattr(s.ownership, "value", s.ownership)), route, f"{int(round(b.build_capacity_t * 1000))}G"])
    print(f"Wrote {len(rows)} rows to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("future_builds_simulated.csv")))
