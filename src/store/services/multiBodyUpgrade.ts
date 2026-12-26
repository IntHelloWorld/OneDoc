import { deepEqual } from "../../lib/style/pointer";
import { listDotxTemplates, multiBodyUpgrade, pickSaveOdPath, type UpgradeReview } from "../../lib/tauri";
import { STALE_WRITING_ERROR } from "../../lib/writingPolicy";
import type { StoreGet } from "../types";
import { sessionFor, stillActive } from "./multiBodySession";

/** A reviewed change is local to the current writing generation.
 * Neither a refresh nor a save dialog can silently switch the target.
 */
export async function reviewUpgrade(get: StoreGet) {
  const start = get();
  const session = sessionFor(start);
  const { key, policy } = session;
  function current() {
    const state = get();
    if (!stillActive(state, start) || state.workspacePath !== start.workspacePath) {
      throw new Error(STALE_WRITING_ERROR);
    }
    const live = sessionFor(state);
    if (live.dirty || live.pending || live.recovery || live.recoveryIssue) {
      throw new Error("请先处理待确认的内容并保存文档");
    }
  }
  current();
  start.invalidatePendingFileSwitch();
  const entries = await listDotxTemplates();
  current();
  const candidates = entries.filter(entry => entry.id === start.templateSnapshot.id);
  const [master] = candidates;
  if (candidates.length !== 1 || master.sourceKind !== "multibody_master" || !master.templateRevision) {
    throw new Error("模板库中未找到对应的多正文模板，请先导入同一模板的新版本");
  }
  const masterRevision = master.templateRevision;
  const review = await multiBodyUpgrade({ action: "review", key, masterRevision });
  current();
  const fixed = policy.owners.filter(o => o.kind === "fixed").length;
  if (!review?.reviewId || !deepEqual(review.key, key) || review.masterRevision !== masterRevision ||
      review.previousName !== start.templateSnapshot.name || review.nextName !== master.name ||
      review.fixedCount !== fixed || review.writableCount !== policy.owners.length - fixed ||
      review.fieldCount !== policy.editableFieldKeys.length) {
    throw new Error("模板核对结果不一致，请重新检查");
  }
  function check(result: UpgradeReview) {
    if (!deepEqual(result, review)) throw new Error("升级回执与核对结果不一致，请检查目标路径");
  }
  const { reviewId } = review;
  return {
    review,
    async cancel() {
      current();
      check(await multiBodyUpgrade({ action: "cancel", key, reviewId }));
    },
    async apply() {
      current();
      start.invalidatePendingFileSwitch();
      const target = await pickSaveOdPath(key.path.replace(/\.od$/i, " 升级副本.od"));
      current();
      if (!target) return false;
      check(await multiBodyUpgrade({ action: "apply", key, reviewId, target }));
      if (stillActive(get(), start)) {
        get().showToast("success", "已保存升级副本，当前仍为原文档 · " + target);
        void get().refreshFileTree();
      }
      return true;
    },
  };
}
