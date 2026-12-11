import { lstatSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { assertSafeSyncPath } from "../utils/agents";
import { getLocalSyncPath, getRemoteSyncPath } from "../utils/config";
import { isAtOrInside } from "../utils/pathKey";
import { git, NUL } from "./git";

/**
 * Git for Windows clones with `core.symlinks=false` unless symlinks were
 * enabled when it was installed. Git then checks every synced link out as a
 * plain file holding the link's target, and mirroring carries that file home
 * in place of the link. When this machine can create links, turn
 * `core.symlinks` on and restore the links such a checkout left behind, in the
 * clone and in the home directory. A file is only replaced when its content is
 * exactly the target git records for that path: a file a person wrote there is
 * never touched.
 */
export async function restoreCloneSymlinks(
  configDir: string,
  homeDir: string,
  syncPaths: readonly string[],
): Promise<void> {
  const setting = await git(configDir, "config", "--get", "core.symlinks");
  if (!setting.ok || setting.output.trim() !== "false") return;
  if (!canCreateSymlinks(configDir)) return;

  const enabled = await git(configDir, "config", "core.symlinks", "true");
  if (!enabled.ok) return;

  const listed = await git(configDir, "ls-files", "-s", "-z");
  if (!listed.ok) return;
  for (const entry of listed.output.split(NUL)) {
    const match = /^120000 ([0-9a-f]+) 0\t(.+)$/s.exec(entry);
    if (!match) continue;
    const [, blob, path] = match as unknown as [string, string, string];
    if (!syncPaths.some((scope) => isAtOrInside(path, scope))) {
      continue;
    }
    const target = await git(configDir, "cat-file", "blob", blob);
    if (!target.ok) continue;
    restoreLink(configDir, getRemoteSyncPath(path, configDir), target.output);
    restoreLink(homeDir, getLocalSyncPath(path, homeDir), target.output);
  }
}

function canCreateSymlinks(configDir: string): boolean {
  const probe = join(configDir, ".git", "git-agents-symlink-probe");
  try {
    rmSync(probe, { force: true });
    symlinkSync("target", probe);
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function restoreLink(base: string, path: string, target: string): void {
  try {
    assertSafeSyncPath(base, path);
    if (!lstatSync(path).isFile()) return;
    if (readFileSync(path, "utf8") !== target) return;
  } catch {
    return;
  }
  unlinkSync(path);
  symlinkSync(target, path);
}
