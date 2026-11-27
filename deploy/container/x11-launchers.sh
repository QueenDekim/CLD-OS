#!/bin/sh
set -eu

directory=/usr/local/share/applications
install -d -m 0755 "$directory"

while IFS='|' read -r command name icon category arguments; do
    cat > "$directory/cld-${command}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$name
Exec=/usr/bin/$command${arguments:+ $arguments}
TryExec=/usr/bin/$command
Icon=$icon
Categories=$category;
Terminal=false
EOF
done <<'APPS'
xclock|XClock|accessories-clock|Utility
xeyes|XEyes|applications-accessories|Utility
xcalc|XCalc|accessories-calculator|Utility
xedit|XEdit|accessories-text-editor|Utility|%f
xmag|XMag|system-search|Utility
xload|XLoad|utilities-system-monitor|System
xlogo|XLogo|applications-graphics|Graphics
bitmap|Bitmap|applications-graphics|Graphics
APPS
