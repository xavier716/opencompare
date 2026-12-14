# 作为 Git 外部 diff / merge 工具

OpenCompare 提供两个兼容入口，参数顺序与 Git 调用外部工具时一致：

- `opencmp git-diff <left> <right>`：等价 `opencmp diff`，供 `difftool` 使用
- `opencmp git-merge <base> <left> <right> <output>`：三向合并并把结果写入 `output`，供 `mergetool` 使用

## 配置（命令行版本）

把 `opencmp` 指向 `node <项目路径>/dist/cli/main.js`，例如 Windows 下创建一个 `opencmp.cmd`：

```bat
@echo off
node "C:\path\to\opencompare\dist\cli\main.js" %*
```

然后配置 Git：

```bash
git config --global diff.tool opencompare
git config --global difftool.opencompare.cmd "opencmp git-diff \"$LOCAL\" \"$REMOTE\""
git config --global difftool.prompt false

git config --global merge.tool opencompare
git config --global mergetool.opencompare.cmd "opencmp git-merge \"$BASE\" \"$LOCAL\" \"$REMOTE\" \"$MERGED\""
git config --global mergetool.opencompare.trustExitCode false
git config --global mergetool.keepBackup false
```

使用：

```bash
git difftool HEAD~1 HEAD
git mergetool
```

## 配置（桌面安装版）

安装版会创建 `OpenCompare.exe`。可以把 `%LOCALAPPDATA%\Programs\OpenCompare\OpenCompare.exe` 作为外部工具，通过 `opencmp.cmd` 包装同样的参数；portable 版直接在解压目录运行 `OpenCompare.exe` 即可，无需安装。

## 行为说明

- `git-diff` 以文本方式对比并输出差异，退出码 1 表示存在差异。
- `git-merge` 使用 diff3 风格的三向合并；存在冲突时在输出文件里写入带冲突标记的内容，`trustExitCode false` 让 Git 保留文件供人工处理。
- 所有操作都是本地只读/写文件，不发起网络请求。

## 脚本自动化

`opencmp script <file.json>` 可以批量执行对比、同步计划与报告生成，适合放进计划任务或 CI。示例见 `examples/compare-script.json`：

```bash
opencmp script examples/compare-script.json --cwd . --dry-run
opencmp script examples/compare-script.json --cwd . --report build/compare-report.html
```

`--dry-run` 保证不写入任何文件；`sync-apply` 步骤必须显式写 `"confirm": true` 才会真正执行。
