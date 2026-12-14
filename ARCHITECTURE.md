# 架构与设计决策

## 分层与依赖方向

```
CLI / HTTP API / Web UI  (adapters)
            ↓
core: diff · compare · sync · merge · table · image · archive · script · report · sessions
            ↓
ports: FileSystemPort · 路径安全  (boundaries)
            ↓
domain: 类型 · Result · AppError · 规则  (no I/O)
```

规则：

1. **领域层不依赖运行时**。只有纯类型、`Result` 与带标签的 `AppError`。
2. **核心算法不直接调用 `node:fs`**。目录对比、同步执行都只依赖 `FileSystemPort`，测试注入内存实现，未来可替换为压缩包或远端实现。
3. **错误是值**。跨层边界返回 `Result<T, AppError>`，不跨越层抛异常；HTTP 与 CLI 负责把错误渲染成人读/机器读的形式。
4. **边界只解析一次**。用户输入的正则、glob、路径在进入领域前完成编译/规范化；`ExactOptionalPropertyTypes` 下显式省略可选字段而不是写入 `undefined`。

## 关键算法

- `myersDiff`：Myers O(ND) 最短编辑脚本，先裁剪公共前后缀，带编辑预算；超预算返回保守差异并标记 `approximate`，不做无界计算。
- `diffText`：在规范化键上求行级差异，行级替换再求字符级差异；显示始终使用原文，忽略规则只影响相等性。
- `compareTrees`：对两侧相对路径取并集；先按大小快速判定，再用 SHA-256 精确比较；哈希计算受并发上限约束；结果组装为树。
- `planSync`：纯函数，将比较结果转为一个确定性的动作列表。执行器另行负责落地、路径校验与复制后校验。
- `mergeThreeWay`：diff3 风格。将两侧改动映射为基准区间，重叠区间分组合并，未重叠的自动应用，重叠且内容不一致的输出冲突标记。
- `compareTables`：把分隔文本、Excel 工作簿（`.xls` BIFF8、`.xlsx`、`.xlsm`、`.xlsb`、`.ods`）与 DBF 统一解析成二维表，格式由文件内容（OLE2/ZIP 魔数、xBase 文件头结构）判定而非扩展名；文本经 `core/text/encoding` 检测编码（BOM、UTF-8、UTF-16、GB18030、Windows-1252），二进制内容返回明确错误而不是乱码；支持表头行自动识别、按关键列或位置对齐、数值/日期容差、隐藏列与排序；输出单元格级状态供双栏渲染。
- `compareImages`：解码 PNG/JPEG 到 RGBA，按 RGB 容差统计差异像素，生成左/右/叠加三张 PNG（data URL）。
- `compareArchives`：`fflate` 读取 ZIP，目录递归生成 CRC32 快照，两者统一为条目映射后按名称/CRC/大小比较。
- `runScript`：zod 校验的 JSON 任务序列，逐步调用上述核心能力，收集日志并生成 HTML 执行报告；写操作需 `confirm` 或 `--dry-run` 保护。

## 安全边界

- `normalizeRelativePath` 拒绝绝对路径、NUL、`..` 逃逸；`resolveWithinRoot` 再验证解析后的路径仍位于根目录内，Windows 下大小写不敏感。
- 同步执行器拒绝符号链接作为复制源、写入目标或删除目标；复制完成后比对 SHA-256。
- HTTP 服务只监听回环地址，所有输入路径经 `assertPath` 校验；`confirm: true` 才执行写操作。
- 报告渲染对所有动态内容转义，避免把文件路径或文件内容变成可执行 HTML。

## 已知取舍

- 二进制对齐使用固定 64 字节块指纹并逐字节验证，优先确定性与可预测内存，而非最优对齐。
- 大差异超过编辑预算时降级为保守差异，UI 明确标注 `approximate`。
- 三向合并的冲突以标准标记写入输出文件，用户可以手工编辑；当前没有交互式冲突解决器。
- FTP/SFTP/云存储、注册表/媒体标签解析与行内编辑尚未实现，见 `ROADMAP.md`。桌面壳通过 Electron 在进程内启动 HTTP 服务，复用同一套 API。
