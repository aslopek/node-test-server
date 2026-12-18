#!/usr/bin/env bash

NODE_VERSIONS=(22.0.0 22 24 26)

echo Build application using node@${NODE_VERSIONS[0]}
npx --yes node@${NODE_VERSIONS[0]} -e "const child_process = require('child_process');console.log('Build using node.js v' + process.versions.node);child_process.execSync('npm run build', {stdio: 'inherit'})" || exit 1

for version in "${NODE_VERSIONS[@]}"
do
  echo Run tests using node@$version
  npx --yes node@$version test.js
done
