# OpenCompare

开源、本地优先的文件与文件夹对比、合并和同步工具。用 TypeScript 严格模式编写，核心算法为纯函数，所有 I/O 通过可替换的文件系统端口完成。

灵感来自 Beyond Compare 的功能模型，工程规范参考 [REA](https://github.com/morluto/rea)：领域语义与适配器分层、错误即值、配置变更先预览后写入、边界输入显式校验。

## 1.1.4 亮点

- **默认完整呈现**：文件夹对比默认展开全部文件与子目录、显示全部条目；名称列按最长内容自动撑开，长文件名不再被截断；路径栏始终保留最后一级目录名。
- **状态单独成栏**：文件夹对比的状态从左右两栏抽出，作为两栏之间独立的一栏，一行只显示一次；左右两栏从名称开始完全对称，各多出一列宽度，三栏滚动同步。
- **设置栏完全收起**：顶栏「⚙ 设置」一键折叠右侧设置，宽度归零让对比内容占满窗口，展开/收起状态持久化。
- **目录属性可自选**：文件夹对比用“列设置”勾选显示类型、修改时间、大小、权限、SHA-256 与差异原因，宽度与可见性均持久化。
- **文件夹列宽可调**：表头拖拽调整、一键自适应与重置，宽度持久化、两侧滚动同步；长文件名与差异原因可完整显示。
- **引擎可信**：patience / myers 可选对齐、超时降级、行移动识别；JSON 可按结构比较，键顺序与缩进不算差异。
- **差异可解释**：文件夹逐行说明原因，识别重命名/移动且只计一处差异；时间容差与整体时移单独提示。
- **入口无摩擦**：命令行两个路径直接启动、单实例转交、拖放路径、Setup 注册资源管理器右键菜单、记住窗口状态。
- **大文件可用**：hex 视图按窗口虚拟加载，差异导航有明确落点；字节缓存有硬性寿命上限，避免陈旧结论。

详细对标与边界见 [对标研究](docs/RESEARCH-BEYOND-COMPARE.md) 与 [更新记录](CHANGELOG.md)。

## 快速开始

```bash
npm install
npm run build        # 编译 CLI + Web 界面
npm test             # 运行测试
npm run check        # 类型检查 + lint + 格式检查
```

开发与调试：

```bash
npm run dev:cli -- diff a.txt b.txt
npm run dev:web                      # Vite 开发服务器（需先启动 opencmp serve）
```

## 命令行

```bash
# 文本对比（忽略大小写与空白差异）
opencmp diff a.txt b.txt --ignore-case --whitespace collapse

# 选择对齐算法、关闭行移动识别；JSON 按结构比较并按 id 对齐数组
opencmp diff a.txt b.txt --algorithm myers --no-moves
opencmp diff a.json b.json --view structured --array-key id

# 文件夹递归对比：glob 任意深度生效，时间容差以秒计
opencmp folders dir-a dir-b --exclude '*.log,node_modules/**' --time-tolerance 2 --ignore-time-shift

# 同步：默认只预览，加 --apply 才写入
opencmp sync dir-a dir-b --direction leftToRight --mirror
opencmp sync dir-a dir-b --apply

# 三向合并 / 二向合并
opencmp merge --base base.txt left.txt right.txt -o merged.txt
opencmp merge left.txt right.txt --preference left

# 二进制差异（十六进制视图）
opencmp hex a.bin b.bin

# 会话管理
opencmp session save session.json --name demo --left a.txt --right b.txt
opencmp session list .

# 本地 Web 界面（默认相对路径限制在 --root 内）
opencmp serve --port 4173 --root .

# 允许界面填写本机任意绝对路径（仍只监听 127.0.0.1）
opencmp serve --port 4173 --root . --allow-any-path

# 表格 / 图片 / 压缩包对比
opencmp table a.csv b.csv --key-columns 0 --numeric-tolerance 0.01
# 旧版 Excel 与 DBF：格式按文件内容识别，GBK 等编码自动检测
opencmp table "生产/估值表.xls" "灾备/估值表.xls"
opencmp table "生产/GZ002182.dbf" "灾备/GZ002182.dbf" --json
opencmp image a.png b.png --tolerance 8
opencmp archive a.zip b.zip

# HTML 报告与自动化脚本
opencmp report a.txt b.txt -o report.html
opencmp report dir-a dir-b --kind tree -o folders.html
opencmp script examples/compare-script.json --cwd . --dry-run

# Git difftool / mergetool 兼容入口
opencmp git-diff a.txt b.txt
opencmp git-merge base.txt left.txt right.txt merged.txt
```

所有命令均支持 `--json`。退出码：`0` 无差异，`1` 发现差异或存在冲突，`2` 错误。

## 桌面应用

```bash
npm run build && npm run desktop                  # 开发模式
npm run desktop -- left.txt right.txt             # 两个路径直接对比
npm run dist:installer                            # Setup 安装包（注册右键菜单）
npm run dist:portable                             # Portable（不写注册表）
```

- 把两个文件/文件夹拖进窗口即开始比较；拖入一个则填到左侧。
- 再次从命令行或右键启动只会把路径交给已有窗口，不会开第二个实例。
- 窗口位置、大小与最大化状态会保存；Setup 版在资源管理器文件夹和文件上提供“用 OpenCompare 比较/打开”。

## 功能现状

| 功能                                                                                   | 状态                                         |
| -------------------------------------------------------------------------------------- | -------------------------------------------- |
| 文本行级对比、字符级 intra-line 差异、patience/myers 可选对齐与行移动识别              | 已实现                                       |
| JSON 按键路径结构对比（顺序/缩进不计，数组可按键对齐）                                 | 已实现                                       |
| 忽略规则（大小写、空白、注释、正则、手工范围）                                         | 已实现                                       |
| 文件夹递归对比（SHA-256 / 大小 / 时间 / 组合）、时间容差与时移解释                     | 已实现                                       |
| 包含/排除过滤（任意深度 glob）、深度限制                                               | 已实现                                       |
| 重命名/移动识别、差异原因列、状态筛选、复制后 SHA-256 校验                             | 已实现                                       |
| 同步计划、镜像、双向冲突、执行后哈希校验                                               | 已实现                                       |
| 二向与三向合并（diff3 风格冲突标记）                                                   | 已实现                                       |
| 二进制块对齐与 hex 视图（虚拟窗口、差异导航、有限寿命缓存）                            | 已实现                                       |
| HTML/JSON 报告、会话持久化                                                             | 已实现                                       |
| 表格（CSV/TSV/Excel xls·xlsx·xlsm·xlsb·ods/DBF）网格对比、键列、数值/日期容差、隐藏列  | 已实现，按内容识别格式、自动检测编码与表头行 |
| 图片（PNG/JPEG）像素对比、RGB 容差、差异叠加图                                         | 已实现                                       |
| ZIP/目录快照对比、十六进制双栏视图                                                     | 已实现                                       |
| 路径选择弹窗（此电脑/全部盘符/快速访问）、明暗主题、双栏固定路径栏                     | 已实现                                       |
| JSON 脚本处理器、HTML/JSON 报告导出、Git 外部工具入口                                  | 已实现                                       |
| 桌面安装版与 Portable 发行包、拖放/右键/单实例/窗口状态                                | 已实现，本版见 `dist-release-1.1.4/`         |
| 默认全展开 + 显示全部条目、名称列自动撑开、路径末级目录名始终可见                      | 已实现，见 1.1.4                             |
| 文件夹条目属性列（类型/修改时间/大小/权限/SHA-256/差异原因，可勾选、可拖拽、可自适应） | 已实现，列设置中按需开启                     |
| 状态独立栏、右侧设置栏一键完全收起（宽度归零、顶栏切换）                               | 已实现，见 1.1.3                             |
| 轻量语法着色                                                                           | 已实现，可与行内差异同时显示                 |
| FTP/SFTP/云存储、注册表/MP3 标签、手动对齐与行内编辑                                   | 路线图上，见 [ROADMAP.md](ROADMAP.md)        |

## 安全模型

- 默认：路径规范化并限制在 `--root` 内，父目录穿越与越界绝对路径一律拒绝。
- 需要对比工作区外目录时，启动参数加 `--allow-any-path`，即可在界面填写本机绝对路径；相对路径仍限制在 `--root` 内并拒绝 `..`。
- 同步默认 dry-run；执行时拒绝通过符号链接写入或删除。
- 复制后计算 SHA-256 校验源与目标一致。
- Web 服务仅绑定 `127.0.0.1`；执行同步需要显式 `confirm: true`。开启 `--allow-any-path` 后本机任意进程都可经该接口读取文件，请勿将端口暴露给不可信程序。
- HTML 报告对所有动态文本做转义。

## 架构

```
src/domain/    契约与错误代数（无 I/O、无 Node 依赖）
src/core/      纯算法：diff、tree、sync、merge、table、image、archive、script、报告、会话
src/ports/     文件系统端口与 Node 实现、路径安全边界
src/cli/       commander CLI 适配器（含脚本处理器与 Git 兼容入口）
src/server/    本地 HTTP API
src/web/       React + Vite 界面（现代侧边导航 + 明暗主题）
src/desktop/   Electron 桌面壳（安装包与 portable 共用）
tests/         单元测试与内存文件系统夹具
```

依赖方向只能向内：`cli/server/web → core → domain`，`core → ports` 仅通过接口依赖。详见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 许可证

MIT。详见 [LICENSE](LICENSE)。
