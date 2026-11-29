import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SETUP_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SETUP_DIR, "..", "..");

export function resolveRepoPath(...segments) {
  return path.join(REPO_ROOT, ...segments);
}

export function repoPathExists(...segments) {
  return fs.existsSync(resolveRepoPath(...segments));
}

export function readRepoTextFile(...segments) {
  return fs.readFileSync(resolveRepoPath(...segments), "utf8");
}

export function readRepoJsonFile(...segments) {
  return JSON.parse(readRepoTextFile(...segments));
}

export function listRepoDir(...segments) {
  return fs.readdirSync(resolveRepoPath(...segments)).sort();
}
