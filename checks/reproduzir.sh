#!/bin/sh
# Execute a partir de qualquer diretório em um clone completo deste fork.
set -eu
cd "$(dirname "$0")"
mkdir -p build
base=88a9b835b5d06ded5c9353749b433560e9d6d80b
for file in web_server.h web_ui.h config.h local_dns.h; do
    git show "$base:$file" > "build/$file"
done
git show 744b3302216f884af8ab4aeda4a8a2fa2b0e9989:web_ui.h > build/inicio.h
git show c43647a100396e88b6b59a7cbdbcc4bf13ab7273:web_server.h > build/ip.h
git show 9b86cd0178e0032e1a8a032b6ee12fa4584f7954:web_ui.h > build/listas.h
git show 9b86cd0178e0032e1a8a032b6ee12fa4584f7954:web_server.h > build/listas_server.h
git show a9d8f0f4a00129ff9df146259d40528b55255b14:web_ui.h > build/visual.h

python3 ip.py
node ip_ui.cjs
node inicio.cjs
python3 listas_server.py
node listas.cjs
ORIGINAL=1 RESULTS=build/antes SOURCE=build/web_ui.h node visual.cjs
node visual.cjs
