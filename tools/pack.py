"""Packs extension/ into the zip that goes to the Chrome Web Store."""
import json, pathlib, zipfile
root = pathlib.Path(__file__).parent.parent
src = root / "extension"
out = root / "store" / f"tabtone-{json.loads((src / 'manifest.json').read_text())['version']}.zip"
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(src.rglob("*")):
        if f.is_file(): z.write(f, f.relative_to(src).as_posix())
print(out.name, out.stat().st_size, "bytes"); print(*zipfile.ZipFile(out).namelist(), sep="\n")
