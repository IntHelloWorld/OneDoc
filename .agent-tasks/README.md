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

When the last Epic is archived, keep the board header and its seven-column separator. Git omits an empty `active/` directory on checkout. Create it with the next Epic.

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
| `DONE` | 仅 `T0Y` | 必须满足：**代码已合入主工作区目标分支并完成约定验证门（含下述 Tier 0/1 分级桌面验收），且在 `BOARD.md` `认领 / 分支`（及 `T0Y` 日志）中记录最终落地 `<sha7> <提交标题>`**（严禁写入未合入或隔离分支的临时 SHA）；对 `[spike]` 而言，要求实测结论与 Go/No-Go 裁决已写入本 `T0Y-*.md` 并同步修订受影响的下游规格 |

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
3. **短命分支开发与 `--ff-only` 落地（暂不走外部 PR 审批）**：每个代码型子任务 `T0Y` 从 `main` 切出短命分支 `task/<id>-<slug>`（并行时配独立 worktree）；隔离区完成验证后记为 `IN_REVIEW`，由主控者执行 `git rebase main` → 在最新提交上跑通 `npm run verify` → `git switch main && git merge --ff-only task/<id>-<slug>` → 推送 `main` → 立即删除已合入的本地 `task/<id>-<slug>` 分支（`git branch -d`），若曾推送远端则同步删除 `origin/task/<id>-<slug>`（`git push origin --delete`），并在 `kill` 已落地的多智能体 worker 后清理对应的已合入临时 `swarm-*` 本地分支 → 再由主控者记录主干落地 Commit SHA 置为 `DONE`（串行依赖若需提前切叠瓦分支且后续上游改写，可用 `git rebase --update-refs` 同步）。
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
- **并行工作分支合入门禁**（在 `task/<id>-<slug>` 合入 `main` 前必查，且 `INV-8` 会在非 `main` 分支自动拦截）：
  ```powershell
  git diff --name-only main...task/<id>-<slug> -- .agent-tasks/
  # 必须为空，严禁在非 main 分支提交任何 .agent-tasks/ 改动
  ```

### 4.2 何时必须提交 vs 何时不提交

| 触发时机 | 是否自动提交与推送 | 标准操作与提交消息格式 |
| :--- | :---: | :--- |
| **展开 Epic（`expand`）** | **必须提交并推 `main`** | 拆分建档 `T0Y-*.md`、`BOARD.md` 写入子任务行并置 Epic 为 `TODO` 后，执行两步提交：`chore(tasks): expand E0X-<slug>`，跑通 `npm run check:docs` 后按 §4.3 推 `main` |
| **合入 `main` 标 `DONE`** | **必须提交并推 `main`** | 先让 `task/*` 跑通 `npm run verify` 并 `git merge --ff-only` 落地 `main` 且按 §4.3 推送，立即删除已合入的本地（及已推送的远端）`task/*` 分支与已合入的 `swarm-*` 本地分支，获取落地 SHA（`<sha7> <提交标题>`）回填 `BOARD.md` 与 `T0Y` 日志后两步提交：`chore(tasks): done E0X-T0Y (<sha7>)` 并推 `main`；非 PR `[spike]` 写入结论并修订下游后提交 `chore(tasks): done E0X-T0Y (spike)` |
| **归档 Epic（`archive`）** | **必须提交并推 `main`** | 先用 **`git mv .agent-tasks/active/E0X-<slug> .agent-tasks/archive/<YYYY-MM>-E0X-<slug>`** 保留 Git 重命名历史，同步从 `BOARD.md` 删行后同笔提交：`chore(tasks): archive E0X-<slug>` 并按 §4.3 推 `main` |
| **跨会话暂停 / 阻塞交接** | **必须提交（可推当前分支）** | 会话结束前中断、进入 `BLOCKED`、或需把接力上下文同步给下一会话/机器时，覆盖写 `Handoff` 并提交：`chore(tasks): handoff E0X-T0Y`（或 `block E0X-T0Y`） |
| **单会话内热执行过程** | **不提交** | 同一会话中刚认领 `IN_PROGRESS`、开发调试期间高频覆盖写的 `Handoff`、或局部步骤更新，均暂留工作区并在会话边界合并提交 |

### 4.3 SHA 失效防线与分级 `git push` 自动化护栏

1. **禁止未落地 SHA**：永远只把已通过 `--ff-only` 合入 `main` 的 `<sha7> <提交标题>` 记作 `DONE`（带提交标题可在极端历史重排后通过 `git log --grep` 追溯）；先完成 `rebase` / 分支内部整理，再补发看板 `chore(tasks)` 提交。
2. **分级 `git push` 自动化护栏**：
   - **任务分支（`task/<id>-<slug>`）**：在当前会话内可直接通过 `--ff-only` 落地 `main` 的短命 `task/<id>-<slug>` 分支默认仅保留在本地，无需推送远端；仅在跨会话交接（`handoff`）、阻塞挂起（`block`）或显式要求远端备份时，在跑通对应本地验证（代码任务跑通 `npm run verify`）后执行 `git push -u origin task/<id>-<slug>`（本地 `rebase`/`compress` 后仅允许对 `task/*` 分支使用 `--force-with-lease`）。一旦分支通过 `--ff-only` 合入 `main` 且 `git push origin main` 成功，必须立即删除本地分支（`git branch -d task/<id>-<slug>`）及远端分支（若已推送则 `git push origin --delete task/<id>-<slug>`），并在 `kill` 已落地 worker 后清理对应的已合入 `swarm-*` 本地分支；同时建议在本仓库开启 `git config --local fetch.prune true` 自动修剪远端失效引用。
   - **主干 `main`（以下 4 项全部满足才自动执行 `git push origin main`，缺一立即停下上报）**：
     1. 当前正处于 `main` 分支，且工作区与暂存区全部干净；
     2. 先执行 `git fetch origin` 并检查 `git merge-base --is-ancestor origin/main main`——**若远端领先或已分叉立即停止报错，绝不自动合并或强推**；
     3. 门禁在当前 `HEAD` 全部通过：若 `origin/main..HEAD` 仅涉及 `.agent-tasks/` 改动跑通 `npm run check:docs`（`INV-1`–`INV-8`），若含任何非任务文件改动必须跑通完整 `npm run verify`；
     4. 仅执行 `git push origin main`，**任何情况下严禁对 `main` 使用 `-f` 或 `--force-with-lease`**。
   - **SSH connection closure (all branches)** — If SSH reports a closed connection during a fetch or push, retry the interrupted operation up to three times after the initial attempt (four attempts total). Stop on success. Block and report if all three retries fail. Before resending a push, fetch and check the target ref. If the intended update or deletion already took effect, treat it as successful. Otherwise recheck the verified revision and branch guardrails. A closed connection during this check consumes the current retry and never starts a new retry budget. Stop and report immediately on other failures, including credential errors, host key failures and unexpected remote changes.
3. **禁止重写/混并看板提交**：禁止对已生成的 `chore(tasks): ...` 提交执行 `git commit --amend`、`squash` 并入业务提交，或把业务改动混入 `chore(tasks)` 提交。

---

## 5. 分级桌面功能验收与隔离边界（`INV-4` + `INV-8`）

### 5.1 三级桌面功能与视觉验收触发门槛

所有自动化门禁与桌面实机验收规约以 [DEVELOPMENT_AND_TESTING.md](../docs/guides/DEVELOPMENT_AND_TESTING.md) 第 4 节为唯一技术 SSOT：

| 验收层级 | 适用范围 | 强制执行门槛 | 账本留痕要求 |
| :--- | :--- | :--- | :--- |
| **Tier 0** | 纯后端、`[refactor]`、`[spike]`、`[docs]`、`[chore]`、`[test]` 等无可见 UI/IPC 体验变更的子任务 | 仅跑 `npm run verify`（无需启动 `tauri dev`） | `T0Y` 日志记录 `npm run verify` 结果 |
| **Tier 1** | 触及 React UI、预览管线或端到端 UI↔IPC 交互的 `[feat]` / `[fix]` 子任务 | `npm run verify` + 针对本次改动路径的 `npm run tauri dev` WebView2 CDP 定向界面验收（无损 PNG + 关键交互帧 + 零 console/IPC 错误） | 产物存本地 `.agent-acceptance/<YYYY-MM-DD>-<TASK-ID>/`；仅将文字结论写入 `T0Y` 进度日志后方可标 `DONE` |
| **Tier 2** | **主任务（Epic）归档前置门**（执行 `git mv` 移入 `archive/` 前必过） | `npm run verify` + 完整 `npm run tauri dev` 全链路录屏（`.webm`/连续帧）+ 关键节点无损 PNG 截图 + 对应 12 步冒烟与 Word/WPS 实机排版核验 | 产物存本地 `.agent-acceptance/<YYYY-MM-DD>-<EPIC-ID>/`；将文字验收结论记入工作区/交接日志并向用户展示关键截图后方可执行归档 |

### 5.2 隔离边界与机械门禁（`INV-4` + `INV-8`）

- **文档、验收产物与运行期隔离**：
  - 本地桌面验收产物（`.agent-acceptance/<YYYY-MM-DD>-<ID>/` 下的 `.webm` 录屏、`.png` 截图、`console.log`、`report.md` 与临时 `workspace/`）**已列入 `.gitignore` 严禁提交进 Git**；`.agent-tasks/` 仅记录文字版验收结论，严禁将截图/视频二进制拷入受跟踪目录。
  - `scripts/verify-docs.mjs` 通过 `SKIP_WALK_DIRS` 跳过 `.agent-tasks/` 与 `.agent-acceptance/`（不受英文文档 `INV-7` 约束）；同时 `INV-4` **机械禁止**公开受跟踪文档（`AGENTS.md`、`README.md`、`docs/**`）使用相对 Markdown 链接指向 `.agent-tasks/` 或 `.agent-acceptance/`（仅允许行内反引号引用）。
  - `src-tauri/src/workspace/rules.rs` 的 `should_ignore` 对所有 `.` 开头隐藏目录统一跳过，天然隔离 `.agent-tasks/` 与 `.agent-acceptance/`。
- **结构、分支纪律与 Git SHA 祖先门禁（`INV-8`）**：每次运行 `npm run check:docs` 与 `npm run verify` 时，[verify-docs.mjs](../scripts/verify-docs.mjs) 的 `INV-8` 自动校验：`BOARD.md` 单表与枚举合法性、`active/` 与看板行一一对应、`EPIC.md`/`T0Y` 无动态状态字段冗余、全部前置依赖在 `BOARD.md` 或 `archive/` 可闭合解析、工作区内部链接无断链，以及在存在 Git 仓库时校验所有非 `[spike]` `DONE` 行的落地 SHA 确实位于 `HEAD` 祖先历史之中、且当前若处于非 `main` 分支不得提交 `.agent-tasks/` 改动。
