# oracle-dig: provenance-first findings for arra. `just` lists the recipes. The same recipe names in every plugin repo.
# ARRA_DIR: a checkout of Soul-Brews-Studio/arra-oracle-v3 with node_modules, new enough to have plugin-owned tables (#3132).
# ARRA_PLUGINS: where `install` copies; default ~/.arra/plugins.
export ARRA_DIR := env_var_or_default("ARRA_DIR", justfile_directory() + "/../arra-oracle-v3")
plugins := env_var_or_default("ARRA_PLUGINS", env_var("HOME") + "/.arra/plugins")

default:
    @just --list

# parse the server files, check plugin.json is JSON, and fail when a file imports arra's source
check:
    bun build --no-bundle index.ts dig-*.ts --outdir /tmp/arra-oracle-dig-check >/dev/null
    bun -e 'JSON.parse(require("fs").readFileSync("plugin.json","utf8"))'
    ! rg -n "from ['\"](@/|@tools/|drizzle-orm)" --glob '!tests/**' --glob '*.{ts,mjs}' . || { echo "a plugin never imports arra's source or drizzle"; exit 1; }
    @echo "ok: files parse, plugin.json is JSON, no core imports"

# hygiene, manifest, loader contract, adoption of core's tables (with the cascade FK), data layer and the golden replay of what core answered (needs ARRA_DIR)
test:
    bun test --isolate tests/

# copy this checkout into arra's plugin folder (a no-op when it already is that folder); arra picks it up without a restart
install:
    #!/usr/bin/env bash
    set -euo pipefail
    dest="{{plugins}}/oracle-dig"
    if [ "$(cd "$dest" 2>/dev/null && pwd -P)" = "$(pwd -P)" ]; then echo "already installed here: $dest"; exit 0; fi
    mkdir -p "$dest"
    rsync -a --exclude .git --exclude node_modules --exclude tests --exclude .github ./ "$dest/"
    echo "installed: $dest (a copy: the loader skips a symlink that leaves the plugins folder)"
