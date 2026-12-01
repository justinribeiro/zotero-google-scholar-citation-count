"""Package a Zotero XPI with locale directories and a root-level manifest."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
src = root / "src"
version = json.loads((src / "manifest.json").read_text(encoding="utf-8"))["version"]
out = root / "build" / ("research-metrics-" + version + ".xpi")
out.parent.mkdir(exist_ok=True)
with ZipFile(str(out.with_suffix(".tmp")), "w", ZIP_DEFLATED) as archive:
    for path in sorted(src.rglob("*")):
        archive.write(str(path), str(path.relative_to(src)))
out.with_suffix(".tmp").replace(out)
print(out)
