import assert from "./support/assert";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { frameworkCompatibility as readCompatibility, studioDistribution } from "../../scripts/release-compatibility";
import { assertStudioReviewExports, readFrameworkArchive } from "../../scripts/framework-archive";
import { testProjectRoot } from "../../scripts/test-project";
import { readStarterFiles, readStarterSelection } from "../../scripts/test-project-source.mjs";
import { assertProjectReleaseLock, assertSupportedProjectRelease, bundledFrameworkVersion, describeStudioRelease, projectProtocol, readProjectRelease, resolveProjectInstallation, studioDistributionMetadata, studioInstallation, studioRelease, studioReleaseArchive } from "../server/project-release";

const frameworkCompatibility = { minimumStudio: studioRelease, protocol: projectProtocol, capabilities: ["test-capability"] };
const bundledManifest = { name: "aws-studio", version: bundledFrameworkVersion, studioCompatibility: frameworkCompatibility };

/** The shape npm pack writes: a gzipped ustar archive whose manifest is package/package.json. */
function tarball(manifest: object): Buffer {
  const body = Buffer.from(JSON.stringify(manifest)), header = Buffer.alloc(512);
  header.write("package/package.json", 0);
  header.write("0000644\0", 100);
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar\u000000", 257);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return gzipSync(Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512), Buffer.alloc(1024)]));
}

function fixture<T>(use: (root: string) => T): T {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "studio-release-")));
  try { return use(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

function installation(root: string, contents?: Buffer): string {
  const directory = path.join(root, "studio");
  mkdirSync(path.join(directory, "release"), { recursive: true });
  if (contents) writeFileSync(path.join(directory, "release", `aws-studio-${bundledFrameworkVersion}.tgz`), contents);
  return directory;
}

test("Studio's installation is the directory that carries its release metadata", () => {
  assert.equal(studioInstallation, path.resolve(__dirname, "../.."));
  assert.ok(existsSync(path.join(studioInstallation, "scripts/studio-release.json")));
});

test("the bundled framework admits the Studio source release", () => {
  const { release, compatibility } = resolveProjectInstallation(testProjectRoot);
  assert.equal(release.version, bundledFrameworkVersion);
  assert.equal(compatibility.protocol, projectProtocol);
});

function bundledFixture(root: string) {
  if (!studioDistributionMetadata.frameworkIntegrity) return { bytes: tarball(bundledManifest), compatibility: frameworkCompatibility };
  // The prepared app installs the development build. The published bundle's
  // digest is bound to the original archive in the pinned starter tree.
  const name = `aws-studio-${bundledFrameworkVersion}.tgz`;
  const entry = readStarterFiles(readStarterSelection()).find(file => file.relative === `vendor/${name}`);
  assert.ok(entry, `The pinned starter must retain the frozen framework archive ${name}.`);
  const archive = path.join(root, name);
  writeFileSync(archive, entry.bytes);
  const { manifest, integrity } = readFrameworkArchive(archive);
  assert.equal(integrity, studioDistributionMetadata.frameworkIntegrity);
  const compatibility = readCompatibility(bundledFrameworkVersion, manifest?.studioCompatibility);
  assert.ok(compatibility);
  const engines = manifest?.engines;
  return { bytes: entry.bytes, compatibility, ...(typeof engines?.node === "string" && typeof engines.npm === "string" ? { engines: { node: engines.node, npm: engines.npm } } : {}) };
}

test("the actual starter archive supplies the review modules used by the installed host", () => fixture((root) => {
  // testProjectRoot uses a fresh source pack, which can mask stale vendor bytes.
  const { bytes } = bundledFixture(root);
  const file = path.join(root, "host.tgz");
  writeFileSync(file, bytes);
  const { manifest } = readFrameworkArchive(file);
  assert.ok(manifest);
  assertStudioReviewExports(manifest);
  const exports = { ...manifest.exports as Record<string, string> };
  delete exports["./contract-chain/ownership"];
  assert.throws(() => assertStudioReviewExports({ exports }), /contract-chain\/ownership/);
}));

test("Studio finds the framework archive bundled in its own installation", () => fixture((root) => {
  const { bytes, ...expected } = bundledFixture(root);
  const studio = installation(root, bytes);
  assert.deepEqual(studioReleaseArchive(studio), {
    file: path.join(studio, "release", `aws-studio-${bundledFrameworkVersion}.tgz`),
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    version: bundledFrameworkVersion,
    ...expected,
  });
}));

test("a missing or mismatched installation archive is refused by name", () => fixture((root) => {
  const studio = installation(root);
  const archive = path.join(studio, "release", `aws-studio-${bundledFrameworkVersion}.tgz`);
  assert.throws(() => studioReleaseArchive(studio), /framework archive is missing/);
  writeFileSync(archive, tarball({ name: "aws-studio", version: "0.0.0" }));
  assert.throws(() => studioReleaseArchive(studio), /contains aws-studio 0\.0\.0/);
  writeFileSync(archive, tarball({ ...bundledManifest, name: "other" }));
  assert.throws(() => studioReleaseArchive(studio), /contains other/);
  if (studioDistributionMetadata.frameworkIntegrity) {
    writeFileSync(archive, tarball(bundledManifest));
    assert.throws(() => studioReleaseArchive(studio), /does not match the installed Studio release digest/);
  }
  writeFileSync(archive, "not an archive");
  assert.throws(() => studioReleaseArchive(studio), /is not a readable npm package/);
  rmSync(archive);
  mkdirSync(archive);
  assert.throws(() => studioReleaseArchive(studio), /must be a regular file/);
}));

test("startup reports the installation archive and ignores the retired archive variable", () => fixture((root) => {
  const studio = installation(root, bundledFixture(root).bytes);
  const decoy = path.join(root, "decoy.tgz");
  writeFileSync(decoy, tarball(bundledManifest));
  const previous = process.env.AWS_STUDIO_RELEASE_ARCHIVE;
  process.env.AWS_STUDIO_RELEASE_ARCHIVE = decoy;
  try {
    assert.equal(describeStudioRelease(studio), `AWS Studio ${studioRelease} · framework ${bundledFrameworkVersion}: ${path.join(studio, "release", `aws-studio-${bundledFrameworkVersion}.tgz`)}`);
    rmSync(path.join(studio, "release"), { recursive: true });
    assert.match(describeStudioRelease(studio), /framework archive is missing.*Projects still open/);
  } finally {
    if (previous === undefined) delete process.env.AWS_STUDIO_RELEASE_ARCHIVE;
    else process.env.AWS_STUDIO_RELEASE_ARCHIVE = previous;
  }
}));

test("admission uses the declared Studio minimum and protocol independently of framework numbering", () => {
  const pin = { version: "7.0.0", spec: "7.0.0" };
  const contract = { minimumStudio: "2.2.0", protocol: 1, capabilities: ["new-capability"] };
  assert.deepEqual(assertSupportedProjectRelease(pin, contract, "2.2.0"), contract);
  assert.throws(() => assertSupportedProjectRelease(pin, contract, "2.1.0"), /requires AWS Studio version 2\.2\.0 or higher/);
  assert.throws(() => assertSupportedProjectRelease(pin, { ...contract, protocol: 2 }, "3.0.0"), /project protocol 2/);
  assert.throws(() => assertSupportedProjectRelease(pin, undefined, "3.0.0"), /no compatibility information/);
  assert.throws(() => assertSupportedProjectRelease(pin, { ...contract, capabilities: ["ambiguous", "ambiguous"] }, "3.0.0"), /invalid AWS Studio compatibility/);
  assert.equal(assertSupportedProjectRelease({ version: "2.0.0", spec: "2.0.0" }, undefined, "2.2.0").minimumStudio, "2.0.0");
});

test("private release admission orders numeric builds and the stable release", () => {
  const pin = { version: "1.0.3-mvp.10", spec: "1.0.3-mvp.10" };
  const contract = { minimumStudio: "1.0.3-mvp.10", protocol: 1, capabilities: [] };
  for (const current of ["1.0.3-mvp.10", "1.0.3-mvp.11", "1.0.3", "1.0.4-mvp.1"]) {
    assert.deepEqual(assertSupportedProjectRelease(pin, contract, current), contract);
  }
  for (const current of ["1.0.2", "1.0.3-mvp.2"]) {
    assert.throws(() => assertSupportedProjectRelease(pin, contract, current), /requires AWS Studio version 1\.0\.3-mvp\.10 or higher/);
  }
  const stable = { ...contract, minimumStudio: "1.0.3" };
  assert.throws(() => assertSupportedProjectRelease(pin, stable, "1.0.3-mvp.99"), /requires AWS Studio version 1\.0\.3 or higher/);
  assert.deepEqual(assertSupportedProjectRelease(pin, stable, "1.0.3"), stable);
});

test("stable and private archive pins require their exact lockfile paths and versions", () => fixture((root) => {
  const stable = "file:vendor/aws-studio-1.0.2.tgz";
  const candidate = "file:vendor/private/aws-studio-1.0.3-mvp.10.tgz";
  for (const [version, spec] of [["1.0.2", stable], ["1.0.3-mvp.10", candidate]] as const) {
    const manifest = { dependencies: { "aws-studio": spec } };
    writeFileSync(path.join(root, "package.json"), JSON.stringify(manifest));
    function writeLock(installedVersion: string, resolved: string): void {
      writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {
        "": manifest, "node_modules/aws-studio": { version: installedVersion, resolved, integrity: "sha512-test" },
      } }));
    }
    const pin = readProjectRelease(root);
    assert.deepEqual(pin, { version, spec, section: "dependencies" });
    assert.ok(pin);
    writeLock(version, spec);
    assert.doesNotThrow(() => assertProjectReleaseLock(root, pin));
    writeLock(version, spec === candidate ? stable : candidate);
    assert.throws(() => assertProjectReleaseLock(root, pin), /must match package-lock/);
    writeLock(version === "1.0.2" ? "1.0.3-mvp.10" : "1.0.2", spec);
    assert.throws(() => assertProjectReleaseLock(root, pin), /must match package-lock/);
  }
  for (const spec of ["file:vendor/aws-studio-1.0.3-mvp.01.tgz", "file:vendor/aws-studio-1.0.3-rc.1.tgz", "file:../aws-studio-1.0.3-mvp.10.tgz"]) {
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { "aws-studio": spec } }));
    assert.throws(() => readProjectRelease(root), /using an exact release or a project-local AWS Studio tarball/);
  }
}));

test("private release metadata keeps Node and npm versions stable", () => {
  const metadata = {
    version: "1.0.3-mvp.10",
    frameworkVersion: "1.0.3-mvp.9",
    runtime: { node: "26.13.0", npm: "11.20.0" },
  };
  assert.deepEqual(studioDistribution(metadata), metadata);
  for (const key of ["node", "npm"] as const) {
    assert.throws(() => studioDistribution({
      ...metadata, runtime: { ...metadata.runtime, [key]: metadata.runtime[key] + "-mvp.1" },
    }), /Invalid AWS Studio distribution metadata/);
  }
  for (const version of ["1.0.3-mvp.01", "1.0.3-rc.1", "1.0.3+build.1"]) {
    assert.throws(() => studioDistribution({ ...metadata, version }), /Invalid AWS Studio distribution metadata/);
    assert.throws(() => studioDistribution({ ...metadata, frameworkVersion: version }), /Invalid AWS Studio distribution metadata/);
  }
});
