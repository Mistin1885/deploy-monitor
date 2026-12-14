#!/bin/sh
set -eu

cd "$1"

# Rewrite tarball URLs in the build copy only. Yarn still checks the lockfile hashes.
npm_registry=https://registry.npmjs.org
sed -i "s|^  resolved \"https://registry\.yarnpkg\.com/|  resolved \"$npm_registry/|" yarn.lock

install_dependencies() {
    yarn install --frozen-lockfile --non-interactive --registry "$npm_registry" \
        --network-concurrency 4 --network-timeout 120000 --cache-folder "$1"
}

if ! install_dependencies /yarn-cache; then
    echo 'Yarn install failed. Retrying once with an empty cache.' >&2
    retry_cache="$(mktemp -d)"
    trap 'rm -rf -- "$retry_cache"' EXIT
    install_dependencies "$retry_cache"
fi
