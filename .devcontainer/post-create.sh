#!/bin/sh

set -e

# Install the pnpm version that the `packageManager` field of package.json pins
npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('+')[0].split('@')[1]")"
pnpm run preinstall
pnpm ci
pnpm run electron
