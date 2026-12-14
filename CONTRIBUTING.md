# 贡献指南

## 开发环境

Node.js 20+，npm 10+。

```bash
npm ci
npm run check
npm test
npm run build
```

提交前必须满足：

- `npm run typecheck` 通过（严格模式 + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`）。
- `npm run lint` 零警告；`npm run format:check` 通过。
- `npm test` 全绿；新增行为必须带测试，优先通过公共 API 测试语义，而不是测试实现细节。
- 修改核心算法时补充边界用例：空输入、重复内容、超预算、非法路径、权限与符号链接。

## 代码约定

- 新增跨层数据结构放在 `src/domain/types.ts`，错误使用 `AppError` 的带标签变体。
- 新增 I/O 能力先扩展 `FileSystemPort`，再在 `NodeFileSystem` 实现；不要从核心模块直接引入 `node:fs`。
- 导出函数默认不可变，不修改入参；内部可变结构限定在构造阶段。
- 提交信息使用 Conventional Commits：`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`。破坏性变更用 `!` 或 `BREAKING CHANGE:` 页脚。

## 添加新比较类型的步骤

1. 在 `domain/types.ts` 定义结果契约。
2. 在 `core/` 实现纯算法并写测试。
3. 在 `cli/commands.ts` 与 `server/app.ts` 暴露适配器。
4. 在 Web UI 增加视图，并更新 `README.md` 与 `ROADMAP.md`。

## 安全

不要提交真实凭据、个人数据或测试目标文件。发现漏洞请按 `SECURITY.md` 所述方式报告。
