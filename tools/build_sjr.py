"""Convert a SCImago Journal Rankings CSV export to the bundled journal index."""
import csv
import json
import re
import sys
from pathlib import Path


def build(source, destination):
    with source.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream, delimiter=";")
        year, = [m[1] for field in reader.fieldnames
                 for m in [re.fullmatch(r"Total Docs\. \((\d{4})\)", field)] if m]
        rows = []
        for row in reader:
            if row["Type"] != "journal" or row["SJR Best Quartile"] not in ("Q1", "Q2", "Q3", "Q4"):
                continue
            rows.append([row["Title"], row["Issn"], row["SJR Best Quartile"],
                         float(row["SJR"].replace(",", ".")), int(row["H index"]),
                         row["Categories"], row["Country"], row["Publisher"]])
    if not rows:
        raise ValueError("No ranked journals found")
    destination.write_text('{"year":' + year + ',"rows":[\n' +
                           ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":"))
                                      for row in rows) + "\n]}\n", encoding="utf-8")
    print(year, len(rows), destination)


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]))
