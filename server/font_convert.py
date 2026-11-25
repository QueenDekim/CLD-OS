"""Extract a collection face or wrap an installed legacy outline as OpenType."""

from pathlib import Path
import sys

source, index, target = sys.argv[1:]
if Path(source).suffix.lower() in ('.ttc', '.otc', '.dfont'):
    from fontTools.ttLib import TTFont

    with TTFont(source, fontNumber=int(index) & 0xffff) as font:
        font.flavor = None
        font.save(target)
else:
    import fontforge

    font = fontforge.open(source)
    font.generate(target)
    font.close()
