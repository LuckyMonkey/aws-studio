#!/bin/sh
# make-project.sh <studio-install> <project-dir>: build the fridge's empty host project for AWS Studio 1.0.
# aws-studio is not on npm: pack it from the installation's own source (a project-local tarball is a supported pin).
# The generic host peer (@repo/framework-generated, made by Matt's studio-bootstrap) is packed too: as a file: folder
# npm 11's arborist crashes placing it as aws-studio's peer ("reading 'matches'").
set -eu
INSTALL=$1; P=$2
[ -f "$INSTALL/.cache/test-project-bootstrap/framework-generated/package.json" ] || { echo "host peer missing: install Studio's dependencies first" >&2; exit 2; }
cd "$INSTALL" && npm pack ./packages/aws-studio --pack-destination "$P" --silent >/dev/null
cd "$INSTALL/.cache/test-project-bootstrap/framework-generated" && npm pack --pack-destination "$P" --silent >/dev/null
# Pin the tarballs npm pack just made: Studio reads the release version from the file name, so a hard-coded
# aws-studio-1.0.0.tgz breaks the first time Matt ships a new version.
cd "$P"
A=$(ls aws-studio-*.tgz); G=$(ls repo-framework-generated-*.tgz)
[ "$(echo "$A" | wc -l)" = 1 ] && [ "$(echo "$G" | wc -l)" = 1 ] || { echo "expected one tarball each: $A / $G" >&2; exit 3; }
sed -i "s|\"file:aws-studio-[^\"]*\.tgz\"|\"file:$A\"|; s|\"file:repo-framework-generated-[^\"]*\.tgz\"|\"file:$G\"|" package.json
grep -q "\"file:$A\"" package.json && grep -q "\"file:$G\"" package.json || { echo "could not pin $A / $G in package.json" >&2; exit 4; }
npm install --no-audit --no-fund --ignore-scripts
[ -d .git ] || git init -q --initial-branch=main 2>/dev/null || true
