# OneDoc AI 任务工作区协议

本目录（`.agent-tasks/`）用于跨会话持久化 AI 智能体的架构共识、主/子任务拆解、接力现场与实测结论。本目录**纳入 Git 版本控制**以自动随分支、worktree 与克隆传播给各并行智能体，同时通过 `scripts/verify-docs.mjs`（`INV-4` / `INV-8`）与扫描规则保证结构一致性与公开文档隔离。若在极简快照环境下不存在本目录，智能体按 `AGENTS.md` 与用户指令正常推进即可。

---

## 1. 目录结构规范（唯一四项根目录）

```text
.agent-tasks/
├── BOARD.md                 # 主看板（严格单表；全仓唯一状态 SSOT）
├── README.md                # 本文件：协议、状态机、认领/接力、多智能体与 Git 持续管理 SOP
├── active/                  # 活跃主任务（PLANNING 未展开或已展开实现）
│   ├── E01-<slug>/
│   │   ├── EPIC.md          # 纯静态主任务蓝图（不含动态状态、进度计数或日志）
│   │   └── T01-*.md         # 子任务规格（含覆盖写 Handoff、追加写日志；Spike 结论也写入此文件）
│   └── ...
└── archive/                 # 已归档主任务（<YYYY-MM>-E0X-<slug>/，无归档总账；首次归档前可为空）
```

> 根目录严格只保留 `BOARD.md`、`README.md`、`active/`、`archive/` 四项，不再设置额外独立子目录或归档总账；Spike 实测结论直接写回对应 `T0Y-*.md`，跨任务红线与设计约束直接沉入各自 `EPIC.md`。

---

## 2. 单一状态 SSOT 与 6 态状态机

**`BOARD.md` 的唯一一张总表是全仓状态与认领关系的唯一事实来源（SSOT）**；禁止在 `EPIC.md` 或 `T0Y-*.md` 中重复维护 `- **状态**：`、`0/5` 进度计数或 `最后更新` 时间戳。

| 状态 | 适用范围 | 含义与流转条件 |
| :--- | :--- | :--- |
| `PLANNING` | 仅未展开 `Epic` | 远期或待门控验证的主任务；`BOARD.md` 仅列该主任务行，`active/E0X-<slug>/` 仅保留静态 `EPIC.md`。该行上的 `依赖` 代表**展开门槛**而非直接认领门槛；待条件成熟拆分为 `T0Y-*.md` 写入 `BOARD.md`（各子任务为 `TODO`）后，将主任务改为 `TODO`（表示已展开） |
| `TODO` | 已展开 `Epic` / `T0Y` | 对 `Epic`：表示已拆解展开，实际推进进度与活跃状态由下属子任务实时推导（`Epic` 行不再使用 `IN_PROGRESS`/`BLOCKED`/`IN_REVIEW`/`DONE`，直至全组归档删除）；对 `T0Y`：若**前置依赖均已 `DONE`（或 `-`，或已归档至 `archive/`）且 `认领 / 分支` 为 `-`**，即视为可直接认领开工（不单设 `READY` 状态） |
| `IN_PROGRESS` | 仅 `T0Y` | 已有会话/开发者认领实施；`BOARD.md` 认领列必须写明认领者/会话/分支标识，且 `T0Y` 的 `Handoff` 已填入接力信息 |
| `BLOCKED` | 仅 `T0Y` | 因外部依赖、门禁失败、环境受阻或待裁决挂起；必须同步在 `Handoff` 中写清 `Blocker` 与解阻条件 |
| `IN_REVIEW` | 仅 `T0Y` | 代码与本地门禁已通过（包含在**隔离分支或独立工作区完成提交但尚未合入主目标分支**的阶段，或 `[spike]` 实测结论已写入对应 `T0Y-*.md`），等待审查、合入主干或桌面实机验收 |
| `DONE` | 仅 `T0Y` | 必须满足：**代码已合入主工作区目标分支并完成约定验证门，且在 `BOARD.md` `认领 / 分支`（及 `T0Y` 日志）中记录最终落地 `<sha7> <提交标题>`**（严禁写入未合入或隔离分支的临时 SHA）；对 `[spike]` 而言，要求实测结论与 Go/No-Go 裁决已写入本 `T0Y-*.md` 并同步修订受影响的下游规格 |

- **已归档依赖判定规则**：当某任务行依赖的上游 ID（例如 `E01-T05` 或 `E03`）已不在 `BOARD.md` 中时，检查 `.agent-tasks/archive/`——只要对应上游主任务目录已存在于 `archive/<YYYY-MM>-E0X-<slug>/`，该前置依赖即自动视为 `DONE`。

### 任务类型与 `[spike]` 约束

- PR 类型标签严格对应 `AGENTS.md` 规定：`[refactor]`、`[fix]`、`[perf]`、`[feat]`、`[docs]`、`[chore]`、`[test]`，**一个子任务只对应一种纯类型 PR**，严禁混杂重构与行为变更。
- **`[spike]` 为非 PR 限时实验任务**：不以向主干提代码 PR 为交付目标。临时探索代码留在本地未提交或独立实验分支并在结论落地后清理，唯一持久产物直接写入该 `[spike]` 文件的 `## 实测结论与裁决` 与 `Handoff -> Decisions`（必要时据此修订 `EPIC.md` 或下游 `T0Y-*.md` 规格，并在该 `[spike]` 日志中留痕）。

---

## 3. 认领、接力（Handoff）与多智能体协作纪律

### 3.1 `EPIC.md` 静态化与 `T0Y-*.md` 双段记录

- **`EPIC.md` 静态蓝图规则**：只包含目标、架构红线、依赖图、子任务清单链接与归档退出条件，**绝不写入动态状态、`0/5` 进度计数或进度日志**；技术蓝图本身可随 `[spike]` 决策门或范围裁决修订（修订记录写入对应子任务日志）。
- **`T0Y-*.md` 固定两类活动区块**：
  1. `## 接力现场（Handoff，暂停时覆盖写）`：每次认领、暂停、阻塞、交接或完成时**整段覆盖写**，固定字段如下：
     - `Claimant / Session`
     - `Claimed At`（强制使用带时区偏移的 ISO 8601 时间，例如 `2026-12-05T09:00:00+08:00` 或 `...Z`；超过 `24h` 无更新且无活跃工作树/提交视为 stale claim，允许新会话核对工作区后接管并重设时间）
     - `Branch / Base SHA / Worktree`
     - `Modified / Uncommitted`
     - `Last Green Command`
     - `Blocker`
     - `Next First Action`
     - `Decisions`
  2. `## 进度日志（追加写）`：按日期追加一行简述完成事项、`Commit SHA` 与实测命令摘要，不重复 `Handoff` 现场。

### 3.2 并行工作树与多智能体协作纪律（框架无关）

无论采用并行 `git worktree`、独立分支工作副本，还是任意多智能体编排框架（主控-执行器、团队消息板、流水线或手动作业），均须遵守以下 4 条通用规则，避免看板冲突与状态覆盖：

1. **主工作区单写者（Single-Writer）**：并行执行期间，**仅允许主仓库工作目录（Main Checkout）中的主控者/协调会话修改 `.agent-tasks/`**（认领更新 `BOARD.md`、覆盖写 `Handoff`、追加进度日志、执行归档）。所有隔离副本中的并行业务执行者（Worker / Subagent）对 `.agent-tasks/` **一律只读**，严禁在各自工作副本中改写 `BOARD.md` 或回主目录抢写。
2. **只读基线 + 主控者增量传参**：由于 `.agent-tasks/` 受 Git 跟踪，任意隔离工作副本均可直接只读基线提交里的 `EPIC.md` 与 `T0Y-*.md` 规格；当主工作区在派发后有更新未进入子工作副本基线时，由主控者在派发指令中显式补充最新约束与验收标准。
3. **隔离提交与落地分离**：子执行者在独立分支/工作区完成代码与验证并向编排通道汇报时，主控者记为 `IN_REVIEW`；待验证通过并**合并/拣选回主工作区目标分支**后，再由主控者记录主干最终落地 Commit SHA 并置为 `DONE`。
4. **过程通道与任务账本分离**：多智能体协作中的高频讨论、评审意见、打回返工与实时进度留在编排框架自身的对话或消息通道中，**不往 `T0Y-*.md` 记流水账**；`.agent-tasks/` 仅记录任务级状态跃迁、关键架构裁决与暂停 `Handoff`。

---

## 4. Git 持续变更管理 SOP（独立提交、防串味与防丢失 SHA）

### 4.1 强制两步安全提交命令（防暂存区污染）

更新 `.agent-tasks/` 时**禁止直接执行会打包业务暂存的 `git commit` 或 `git add -A && git commit`**，必须严格使用以下两条命令：

```powershell
git add -A -- .agent-tasks/
git commit --only -m "chore(tasks): <verb> <IDs>" -- .agent-tasks/
```

- 第一步 `git add -A -- .agent-tasks/` 用于将新建 `T0Y-*.md` 及 `git mv` 归档路径纳入索引（`--only` 对尚未跟踪的新路径需要先 `add`）；
- 第二步 `git commit --only ... -- .agent-tasks/` **只提交任务工作区路径**，暂存区里尚未提交的业务代码修改会原封保留不受影响。
- **反向防污染检查**（提交任意业务代码 PR 前必查）：
  ```powershell
  git diff --cached --name-only -- .agent-tasks/
  # 必须为空；若非空先撤出任务目录：git restore --staged -- .agent-tasks/
  ```
- **并行工作分支合入门禁**（将子执行者分支合并/拣选进目标分支前必查）：
  ```powershell
  git diff <target>...<worker> -- .agent-tasks/
  # 必须为空，严禁工作分支携带未经单写者审核的看板改动冲突合入
  ```

### 4.2 何时必须提交 vs 何时不提交

| 触发时机 | 是否自动本地提交 | 标准操作与提交消息格式 |
| :--- | :---: | :--- |
| **展开 Epic（`expand`）** | **必须提交** | 拆分建档 `T0Y-*.md`、`BOARD.md` 写入子任务行并置 Epic 为 `TODO` 后，执行两步提交：`chore(tasks): expand E0X-<slug>` |
| **合入目标分支标 `DONE`** | **必须提交** | 业务 PR 已单独提交并合入目标分支后，获取主干落地 SHA（`<sha7> <提交标题>`），写入 `BOARD.md` 与 `T0Y` 日志，执行两步提交：`chore(tasks): done E0X-T0Y (<sha7>)`；非 PR `[spike]` 写入结论并修订下游后提交 `chore(tasks): done E0X-T0Y (spike)` |
| **归档 Epic（`archive`）** | **必须提交** | 先用 **`git mv .agent-tasks/active/E0X-<slug> .agent-tasks/archive/<YYYY-MM>-E0X-<slug>`** 保留 Git 重命名历史，同步从 `BOARD.md` 删行后同笔提交：`chore(tasks): archive E0X-<slug>` |
| **跨会话暂停 / 阻塞交接** | **必须提交** | 会话结束前中断、进入 `BLOCKED`、或需把接力上下文同步给下一会话/机器时，覆盖写 `Handoff` 并提交：`chore(tasks): handoff E0X-T0Y`（或 `block E0X-T0Y`） |
| **单会话内热执行过程** | **不提交** | 同一会话中刚认领 `IN_PROGRESS`、开发调试期间高频覆盖写的 `Handoff`、或局部步骤更新，均暂留工作区并在会话边界合并提交 |

### 4.3 SHA 失效防线与操作禁区

1. **禁止未落地 SHA**：永远只把已合入主工作区目标分支的 `<sha7> <提交标题>` 记作 `DONE`（带提交标题可在本地历史重写后通过 `git log --grep` 追溯）；先行 `rebase` / `squash`，再补发看板 `chore(tasks)` 提交。
2. **禁止自动推送**：以上全部为**本地提交**，未经用户明确指示，任何智能体**绝不执行 `git push`**。
3. **禁止重写/混并看板提交**：禁止对已生成的 `chore(tasks): ...` 提交执行 `git commit --amend`、`squash` 并入业务 PR，或把业务改动混入 `chore(tasks)` 提交。

---

## 5. 隔离边界与机械门禁（`INV-4` + `INV-8`）

- **文档与运行期隔离**：
  - `scripts/verify-docs.mjs` 通过 `SKIP_WALK_DIRS` 跳过 `.agent-tasks/`（使其不受英文文档 `INV-7` 约束）；同时 `INV-4` **机械禁止**公开受跟踪文档（`AGENTS.md`、`README.md`、`docs/**`）使用相对 Markdown 链接指向 `.agent-tasks/`（仅允许行内反引号引用）。
  - `src-tauri/src/workspace/rules.rs` 的 `should_ignore` 对所有 `.` 开头隐藏目录统一跳过，天然隔离 `.agent-tasks/`。
- **结构与 Git SHA 祖先门禁（`INV-8`）**：每次运行 `npm run check:docs` 与 `npm run verify` 时，[verify-docs.mjs](../scripts/verify-docs.mjs) 的 `INV-8` 自动校验：`BOARD.md` 单表与枚举合法性、`active/` 与看板行一一对应、`EPIC.md`/`T0Y` 无动态状态字段冗余、全部前置依赖在 `BOARD.md` 或 `archive/` 可闭合解析、工作区内部链接无断链，以及在存在 Git 仓库时通过 `git merge-base --is-ancestor <sha> HEAD` 校验所有非 `[spike]` `DONE` 行的落地 SHA 确实位于当前分支历史之中。
