## [2026-12-20 19:42] | Task: 包 README 检查补上能力目录 README 的 frontmatter

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm`

### 📥 User Query

> （上一轮合入后，在列出的后续事项里选了这一项）把「frontmatter 有 `description` 和 `kind`」这一项补进包 README 检查的脚本。

### 🛠 Changes Overview

**Scope:** `scripts/check-package-readmes.mjs`、脚本测试、文档。

**Key Actions:**

- **补上这一项**：每个能力目录的 README（`packages/<能力>/README.md`）要以 `---` 包起来的 frontmatter 开头，里面 `description` 和 `kind` 都有值。没有这一块、这一块不在文件开头、没有收尾的 `---`，报 `no frontmatter`；缺哪个键，或者键后面没写值，报 `frontmatter has no description` / `frontmatter has no kind`。
- **没构建时也查**：这一项只读 README，不读构建出来的插件清单。必需的「仓库基础检查」不安装、不构建，也会拦。失败时不带「先重新构建」的提示。
- **测试**：`scripts/test/package-readmes.test.mjs` 加 3 例：README 不以 frontmatter 开头；缺 `description` 或 `kind`，或者只有键没有值；按命令行跑、没有构建产物时照样报错。原有用例里写对了的 README 夹具补上 frontmatter。
- **文档**：`packages/README.md`「检查」一节和插件结构设计 §8.3 把「`packages/` 下没有第一级包」也列在这个脚本名下，实际是 `check:packages` 里的 `check-package-boundaries.mjs` 查的，两处改成指向它。`packages/README.md` 里「没有构建产物时只检查结构」改成「跳过这两列，其余照常检查」，免得让人以为 frontmatter 这一项没构建时不查。技术债「文档检查」一条去掉已经解决的 frontmatter 部分。

### 🧠 Design Intent (Why)

`packages/README.md`「检查」一节和插件结构设计 §8.3 都写这个脚本会检查能力目录 README 的 frontmatter，脚本里一直没有：上一轮删掉一个目录 README 的这两行，`pnpm check:docs` 照样通过。文档说有的检查，要么真的有，要么从文档里删掉。现有 33 份 README 都有这两项，补上检查不会让任何现有文件失败，所以选了补。

只查有没有，不查 `kind` 的值是不是 `package-group`：文档写的就是「有 `description` 和 `kind`」，仓库里也没有代码读 `kind` 的值。总地图 `packages/README.md` 自己的 frontmatter 不在这一项里，文档没说要查。

这一项放在「有清单才查」的那一段之前。CI 里跑这个脚本的只有「仓库基础检查」，它不构建、拿不到清单，放在后面等于在 CI 里不生效。有一例测试专门按命令行、不带构建产物跑，守住这个位置。

没有引入 YAML 解析：这一块只有两行 `键: "值"`，按行看键名和冒号后面有没有内容就够了。`.gitattributes` 规定检出一律 LF，不用处理 CRLF。

顺带把文档里列在这个脚本名下的其余几项都对了一遍。只有「`packages/` 下没有第一级包」对不上：临时加一个第一级包、一个第三级包，这个脚本都通过，`check-package-boundaries.mjs` 都报错。规则本身是生效的，只是文档指错了脚本，所以只改文档。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：新加的 3 例在改动前的脚本上失败，改动后这份测试 15 例全部通过。真实仓库里 33 个能力目录的 README 全部通过。删掉一个目录 README 的 `description` 和 `kind` 两行，`pnpm check:docs` 报两条并失败；删掉整块、只删 `kind`，分别报 `no frontmatter` 和 `frontmatter has no kind`。在一份不安装、不构建的检出里按「仓库基础检查」的方式跑 `./scripts/ci.sh`：原样通过；删掉那两行后失败；33 份 README 都去掉 frontmatter，报 33 条。
- **未验证**：新测试只在 Linux 上跑过。
- **遗留**：这一项没有遗留。类别、默认两列在 CI 里不核对、构建比源码旧时会误报，这两件还在技术债「文档检查」一条里，这次没动。

### 📁 Files Modified

- `scripts/check-package-readmes.mjs`
- `scripts/test/package-readmes.test.mjs`
- `packages/README.md`
- `docs/design-docs/架构优化/02-插件结构设计.md`
- `docs/exec-plans/tech-debt-tracker.md`
