#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { normalizeSha } from "./sha.mjs";

const REVISION_LABEL = "org.opencontainers.image.revision";
export const NIGHTLY_CHANNEL_ENV = "REGENT_CHANNEL=nightly";

function parseImageInfo(rawJson) {
  try {
    return typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  } catch {
    return null;
  }
}

function platformOf(image) {
  return [image.os, image.architecture, image.variant].filter(Boolean).join("/");
}

function isImageConfig(entry) {
  return Boolean(entry) && typeof entry === "object" && "config" in entry;
}

function platformImages(rawJson) {
  const imageInfo = parseImageInfo(rawJson);
  if (!imageInfo || typeof imageInfo !== "object" || Array.isArray(imageInfo)) return [];
  if ("config" in imageInfo) return [[platformOf(imageInfo), imageInfo]];

  const entries = Object.entries(imageInfo);
  if (!entries.every(([, entry]) => isImageConfig(entry))) return [];
  return entries.toSorted(([a], [b]) => a.localeCompare(b));
}

function revisionOf(image) {
  const revision = image.config?.Labels?.[REVISION_LABEL];
  return typeof revision === "string" ? revision.trim().toLowerCase() : null;
}

function layersOf(image) {
  const diffIds = image.rootfs?.diff_ids;
  return Array.isArray(diffIds) && diffIds.length > 0 ? diffIds.join(",") : null;
}

function allCarryRevision(images, commit) {
  const expected = normalizeSha(commit);
  return (
    Boolean(expected) &&
    images.length > 0 &&
    images.every(([, image]) => revisionOf(image) === expected)
  );
}

function sameLayersAsCanary(images, canaryImages) {
  const canaryLayers = new Map(
    canaryImages.map(([platform, image]) => [platform, layersOf(image)]),
  );
  return (
    images.length === canaryImages.length &&
    images.every(([platform, image]) => {
      const layers = layersOf(image);
      return layers !== null && layers === canaryLayers.get(platform);
    })
  );
}

export function matchesImageRevision(rawJson, commit) {
  return allCarryRevision(platformImages(rawJson), commit);
}

export function imagePlatforms(rawJson) {
  return platformImages(rawJson).map(([platform]) => platform);
}

export function isNightlyChannelImage(rawJson, { commit, canary }) {
  const images = platformImages(rawJson);
  return (
    allCarryRevision(images, commit) &&
    images.every(([, image]) => image.config?.Env?.includes(NIGHTLY_CHANNEL_ENV)) &&
    sameLayersAsCanary(images, platformImages(canary))
  );
}

const USAGE = `usage: nightly-image.mjs <command>, the image JSON on stdin
  match <commit>                        every platform carries the commit's revision label
  platforms                             print the image's platforms, comma-separated
  verify <commit> <canary-json-file>    the nightly image is the canary's layers plus the channel`;

function run(command, args, readImage) {
  if (command === "match" && args.length === 1) return matchesImageRevision(readImage(), args[0]);
  if (command === "platforms" && args.length === 0) {
    const platforms = imagePlatforms(readImage());
    if (platforms.length === 0 || platforms.some((platform) => !platform)) return false;
    console.log(platforms.join(","));
    return true;
  }
  if (command === "verify" && args.length === 2) {
    const [commit, canaryFile] = args;
    return isNightlyChannelImage(readImage(), { commit, canary: readFileSync(canaryFile, "utf8") });
  }
  return null;
}

export function exitCodeFor([command, ...args], readImage) {
  const outcome = run(command, args, readImage);
  if (outcome === null) {
    console.error(USAGE);
    return 2;
  }
  return outcome ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(exitCodeFor(process.argv.slice(2), () => readFileSync(0, "utf8")));
}
