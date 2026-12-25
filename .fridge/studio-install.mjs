// node studio-install.mjs <studio-install>: install AWS Studio 1.0's locked dependencies the way its own launcher does
// (client-app/launch.mjs): pick the Node toolchain, write the generic host peer (@repo/framework-generated, the
// lockfile's file: dependency under .cache/), then npm ci. We call Matt's code instead of copying it, so a change to
// his bootstrap reaches the fridge with the next merge.
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.argv[2] ?? ".");
const load = file => import(pathToFileURL(path.join(root, file)).href);
const { findOrInstallToolchain } = await load("scripts/studio-toolchain.mjs");
const { prepareStudioDependencies } = await load("scripts/studio-bootstrap.mjs");
const runtime = await findOrInstallToolchain(root, process.env);
const loader = await prepareStudioDependencies(root, false, runtime, process.env);
console.log(`AWS Studio dependencies ready: Node ${runtime.version}, npm ${runtime.npmVersion}, loader ${path.relative(root, loader)}`);
