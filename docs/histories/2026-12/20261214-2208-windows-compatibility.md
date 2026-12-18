## [2026-12-14 22:08] | Task: 验证 Windows 桌面端并准备三端候选发布

### 🤖 Execution Context

- **Agent ID**: `Codex /root`
- **Base Model**: `GPT-6`
- **Runtime**: `Codex Windows 10 x64 / Node 22 / pnpm 10.33.0`

### 📥 User Query

> 从 main 开一个 Windows 修复分支，集中完成首次 Windows 验证、缺陷修复、独立 PowerShell 和 Windows 沙箱插件、两层回归测试、三端 CI 和发布准备，确保 Mac 和 Linux 继续可用。

> 继续在同一分支使用 Computer Use 做 Windows 日常使用验收，覆盖已有功能和真实模型，发现问题后修复、复测。

> 补充面向用户的更新日志，提交后向 main 发起 PR。

### 🛠 Changes Overview

- PR #158 的包测试第二片中，Browser Bridge 实例选择与启动状态文件读取在同一时段超时。两个包本地并行复跑三轮均通过。将该片限制为两个包各两个 Vitest worker，保留测试时限和断言。
- 在 Windows PowerShell 5.1 的 AppContainer 回归用例中关闭模块自动加载，复现 Windows Server 上缺少 `Write-Output` 的问题。显式加载内置 Utility 模块，保持网络隔离和写回断言。

- PR #158 第二轮复验中，工作树测试等待实际检出后再查状态，避免把后台任务登记成功当作检出完成。Linux 启动脚本直接解析 Electron 安装路径，避免首次下载提示混入路径。AppContainer 指定内置模块目录，并在 Windows PowerShell 5.1 中先加载驱动器命令。按并发实测调整双 Host 恢复用例总时限，保留独立启动和关闭期限。

- 12 月 18 日跟进 PR #158 的三端检查。修复计划标题层级。Ubuntu 的源码及解压包测试只给待测程序加载临时 AppArmor 规则，保留 Chromium 沙箱。Windows 的共享脚本目录和验收目录使用系统规范路径，避免短路径别名导致路径核对失败。给冷启动的管理目录权限检查和真实插件构建单独设置超时。工作树用例核对检出内容并输出失败原因。
- 按 CodeQL 提示调整设置分区合并、Git Bash 可执行文件解析和 AppContainer 组件校验。用同一文件句柄核对文件身份并读取内容。新增设置分区、保留字段及相对路径回归。验证范围见 PR 的各平台检查。

- 12 月 18 日同步主线 PR #156（`0d3531b4`），处理 21 个文件的冲突。保留无 Git 首开、PowerShell、桌面监控和主线的自进化审批与评估设置。分开维护临时目录引用计数和插件写权限的取消信号，避免作用域冲突。合并 12 月 16、17 日双方的更新记录，补充 18 日修复。
- Windows 上 Git 输出正斜杠，CLI 核对工作树前先统一路径分隔符。内部插件仓库固定换行设置，避免重新提交时误判脏工作树。初始化和升级在临时索引里固定检查脚本的可执行位，保留无关的暂存内容。升级不会改动用户的全局 Git 配置。评估和沙箱测试改用 Windows 普通账户可运行的夹具。合并后验证范围单列在[执行摘要](../../exec-runs/20261214-windows-v020/execution-summary.md)。

- 将 12 月 17 日分散的九个同日标题合为一条[官网更新记录](../../releases/feature-release-notes.md)，补充关闭监控窗后设置开关即时同步的修复。官网解析器要求每个日期只出现一次。站点 38 项测试和 45 页静态构建通过。

- 修复提交 `57f15b07` 的全仓串行回归零失败。脚本测试 431 通过、11 跳过，Vitest 9,201 通过、64 跳过，测试文件 1,041 通过、7 跳过，宣传片 17 通过。静态检查、类型检查、完整构建、基础 CI 与最终文档检查通过。先前一次构建与测试清理共享产物的试验作废，最终结果来自固定产物的完整串行复跑。
- 最终 `57f15b07` 成品追加 1,213 秒持续负载，240 个任务、4 次 Host 重启、12 次重连及 1,200 次内容核对全部通过，无重复主请求或错误。该轮与修复前 1,214 秒对照及此前长时间试验分别记录。
- 固定修复提交 `57f15b07`，从独立的 Git 源码归档和锁定依赖重建同源 Linux x64、arm64 评测 CLI 及完整 Windows ZIP。Linux 两种架构的实际 CLI 均完成持久化和恢复，Windows 原生发布验证 17/17。Windows PowerShell 5.1 解压到中文和特殊字符路径后，29,825 个文件摘要与 ZIP 一致，全量 CRC 通过。双客户端编辑、附件和 13 次并发启动及重开通过。实际桌面复测资源监控的 Alt+F4、关闭按钮、再次开启及重启恢复，当前设置同步正确。两次启动前后，旧会话日志和中文文档的字节摘要均未改变。
- 实际关闭资源监控悬浮窗后，设置已保存为关闭，但当前设置页仍显示开启。设置页现订阅既有设置通知，更新旧版设置和 v4 快照。较早读取不能覆盖新结果，替换回调不重复订阅，卸载时释放订阅并丢弃未完成读取。资源页回归同时核对再次开启使用最新设置版本，17 项定向测试通过。
- 在固定提交 `834f38c7` 的独立源码目录完成 Windows ZIP、两种 Linux 评测 CLI 和原生发布验证。Windows 17 项通过，29,825 个解压文件逐一比对一致，ZIP 全量 CRC 通过。20 分钟负载完成 240 个任务、4 次 Host 重启、12 次重连和 1,200 次内容核对，无错误。实际桌面确认编辑重发后的两轮历史和中文文档保存可跨重启恢复。该包保留为上述设置同步问题的对照，修复成品已完整重建并复验。
- 修复两端编辑提问可能覆盖新内容的问题。编辑器固定打开时的历史代次和位置，接纳时先核对同一提交的回执，再在会话内复查，过期提交不干扰后台任务。修复按住回车时可能提交两次、重连后混入旧页或保留已结束运行状态的问题。
- 在固定提交 `b39506bb` 完成 Windows 全仓、两种 Linux 评测 CLI 及便携包复验。过夜调度连续约八小时，三次停服后五种订阅的 323 条消息与投递记录一致。另在两个便携包确认两个客户端先后编辑历史会覆盖另一端的新轮次，先留作对照。
- 修复 Windows 资源监控窗被主窗遮挡、系统关闭后重弹、正常退出误报、展开后位置偏移和越界。主进程与合计说明不再把独立 Agent 服务算入桌面。
- 结构化文件引用按当前模式校验，只有缺少模式的旧记录才按创建形态判断。
- 修复工程师轨迹可以编辑重发、改变模式、分叉的问题。打开只读轨迹后新建会话沿用用户项目。旧分叉保留历史和整理入口，限制向内部运行目录提交。
- 固定 2ce9a573 完成两种 Linux 架构的随包评测 CLI 持久化与恢复，Windows 干净打包、重开及 Chat 附件复验通过。
- Windows 上 Chat 显示附件已发出，模型却只收到文件引用。改为校验同一批上传后把 UTF-8 文本随消息交给模型，保留原始附件与图片引用，错误映射回本地草稿。Agent 和 Plan 沿用文件引用。
- 固定 f98fe5d0 做干净构建和整包复验，通过 Windows 便携包 17 项原生检查与逐文件校验。全仓暴露两个桌面测试文件问题，分别修复通道用例和原生进程助手定位，等待下一次完整回归。补记近四小时稳定性实测。
- 在 Windows 手动压缩长消息时，模型报告的用量小于本地替换估算，旧逻辑把新摘要也扣掉了。将下限施加在保留部分后再加摘要，未报告基准的旧策略不变。
- 桌面流式消息测试在 Win10 加载沙箱入口时，构建工具把进程助手的路径当成页面资源，导致整个文件未运行。改用模块所在的本地目录定位随包的进程助手。
- 补全本机服务状态和手动重连两个无输入桌面通道的校验用例。此前实现已登记，测试清单缺了这两项。
- 英语学习重启后不能绑定尚未打开的旧会话，两个同名目标无法区分，归档后仍开启并露出内部编号。支持按需恢复本机主会话和分叉，延迟恢复不覆盖较新的选择。归档取消绑定及朗读，排除侧边对话和远程目标。
- 服务因设置修改、改绑或关闭学习而释放片段后，桌面仍在播放，取消时还会向服务重复确认失效片段。现在按服务播放状态中断取数或播放器，区分主动取消和超时。
- 本机语音请求快速失败时，旧的合成中响应盖过较新的失败通知，页面卡在停止播放。现在操作结果、初次查询和通知统一按版本更新。
- Win10 复现同时改语速和填写语音 Key 时，保存 Key 推进设置版本，剩下的参数反复保存失败。现在先按当前版本保存参数，成功后再写凭据并刷新版本。拒绝过期更新时保留输入且不写凭据。
- Win10 上另一份桌面进程占着同一数据目录时，用户看到带内部标识的英文错误。占用解除后，会话列表重试也无法恢复。现在停在启动窗口等待用户重试或退出，重试前重新核对目录占用。
- 同一来源内多个 Skill 共用 ID 时，先按目录名选出有效项，再按显示名排列。设置与运行时共用目录遍历、深度和条数限制。
- 发送前已选 Skill 被停用或移除时，会话从笼统的上下文错误改为指出不可用标识和处理办法。保留其他来源的错误边界。
- 禁用的 Skill 原先仍出现在发给模型的目录中。现在按轮次读取禁用设置，合并来源后移除对应标识，保留扩展页管理能力。
- Win10 复现了 UTF-8 BOM 文件无法安装、小写 skill.md 安装后不可见、缺省标识取错的问题。现在安装与读取共用文件头规则，扩展页按操作结果显示提示。
- 提交 61bbba29 的 12 组检查、类型和构建通过。首次全仓回归保留命令工具两个超时的实测记录，改动后另行复跑。用该提交的完整 ZIP 验证普通用户并发启动和跨版本设置、中文草稿与文件定位。
- Windows 的 dev:stop 原先通过 Bash 寻找本机没有的 lsof，无法停止开发实例。现在只通知本工作目录的开发启动器，由它们自行停止所管理的进程树。保留 macOS 和 Linux 的原有入口。
- 在 PowerShell 按 README 从源码运行检查和打包时，pnpm 原先把相对脚本路径的点号当成命令，直接失败。检查、Git 钩子安装和发布入口改用已有的 Bash 启动脚本。补充便携包使用和手动更新方法。
- 全量回归中两个后台命令测试各等了 30 秒。缩小到启动后立即停止时，Git Bash 可能留下持有输出管道的进程。Windows x64 构建现在把本地编译的作业监督程序放进服务依赖，登记后在作业内启动命令，取消和超时直接关闭作业。正常结束保留有意启动的独立进程。默认 Windows 会话仍只注册 PowerShell。 再启动开发构建时会核对源码和可执行文件摘要，避免替换正在运行的同一版本。
- 修复切到另一会话或新建页后，原会话早已完成却在侧栏持续转圈的问题。主会话运行期间保留事件订阅，结束后按需释放，子智能体仍沿用父会话推送。
- 本机服务连续中断后，桌面原来只显示一次错误，用户得关窗重开，容易丢掉未发的草稿。工作台现在会提示断线，允许在原窗口重新连接。仍保留启动时的失败处理、三次自动恢复上限和旧进程退出约束。重新订阅时也同步普通会话的任务快照，避免已经暂停却一直显示运行中。
- 启动时其他来源依次注册，每次都通知已连接的来源重读同一配置。GitHub 会清掉轮询计时，短时间内把所有仓库再读多遍。现在只在这个来源实际使用的账号或订阅发生变化时更新，换凭据、改路由仍会生效。
- 设置 GitHub 轮询 20 秒时界面原来会显示已保存，运行时依旧至少等 60 秒。另有五种配置检查提示错误，但保存后仍会替换生效值。增加非密钥字段的本地校验，失败保留原配置和凭据。旧版过短间隔继续照原有下限运行。检查和保存连续失败时只显示当前提示。
- 设置里的渠道状态原来在进入时读一次，飞书实际断线仍写已连接，恢复后也可能一直显示错误。现在只在列表可见时定期读 Host，比较时间戳、状态和原因。上次没读完不重发，表单编辑期间停止，取消编辑后重读。
- 实测渠道变更后，平台重投的同一消息在新旧 Space 中各出现一次。单目标托管订阅现在用渠道账号和事件编号检查之前的收件记录。在追加成功和启动回放时建立索引，原订阅撤掉后仍识别已收消息。显式多目标保留原有逐 Space 去重逻辑，删除 Space 时按份释放。
- 复核 Windows 完整开发构建、三小时持续会话、并发启动、跨系统评测包和便携 ZIP。分开记录不同提交的证据及设备与集成限制。
- 快速唤起指定会话后重新进入设置会丢失标题。通过单个会话预览重读标题，处理等待期间切换目标和无法读取的情况，不在设置页面请求全部会话。
- 从宽窗口的设置页快速唤起，右侧面板会挡住整个聊天区，键入却会修改看不到的草稿。按唤起意图直接收起右栏，保留原标签和宽度偏好。
- 文档和聊天中本地链接的 `%23`、`%26`、`%2B` 原来留在文件名里，导致文件不存在、图片读不到。先分离查询、片段，再按本地文件名解码一次，保留编码的分隔符和冒号，外链不变。
- Windows 重开会话先加载尾页，原本给读屏器把第二或第三轮读成第一轮，补页后键盘焦点对应的高亮也移位。现在沿用消息区的完整性判断，未读完历史只读提问摘要。刻度位置改变时按原提问重新定位。
- 渠道检查连接后会展开高级设置，原本可能把结果和操作推到窗口下方。现在按需滚动显示底栏，忽略编辑前发起的旧检查。自定义邮件服务器字段齐全后不再提示补填。
- Windows 发布脚本下载约 42 MB 的 MXC 包超过原有两分钟上限，导致整轮失败。下载改为最多十分钟，允许离线构建指定同版本原始包，两种路径继续校验压缩包和程序摘要。
- 冷启动时本机服务握手超时，第二个进程已连接，桌面却永久停留在空模型和会话读取失败。统一等待重试结果和初始订阅，允许本机握手等待 30 秒。重试耗尽只报告一次，原服务失败后 15 秒仍未退出时提示重启，不并行创建写入进程。
- 手动停止的后台命令和子 Agent 原本会在 Host 重启后单独发起一次模型请求。让运行中与重启索引共用唤醒判据，保留通知供下一步领取，区分用户手动停止和任务自行中断。
- 在别的客户端增删改订阅或调整渠道分流后，已打开的 Space 原来只收到状态，导致开关与状态矛盾、有效来信被标作已删除。现在配置提交后通知受影响的 Space 重读列表，不广播配置。保留读取期间的新状态，补读初次连接时才分配的地址，丢弃晚到的旧列表。
- Windows 拼音浮条挡住右下角详情中的「停止」。将本机命令和子 Agent 共用的停止按钮放到底栏左侧，其他平台保留原位置。
- Windows 输出只有一行但以 CRLF 结束时，后台任务面板原来显示两行。修正行数，保留空行，不在每次计时渲染分割字符串。复制失败允许重试，读取失败时禁止复制过期内容。远端命令卡片改为提示查看详情。
- Web 版本更新提示增加关闭入口。窄屏可以继续阅读下方消息，稍后仍能更新。
- 修复 Web 在宽窄布局切换时重建会话页导致断线期间已读消息及队列消失的问题。运行中和暂停且有待发任务时，提交入口明确提示加入队列。
- 使用同一归档重新构建 Linux 评测包和 Windows 便携版，完成 Win10 与隔离 Debian 虚拟机的配对、文件校验、桌面收发、模型更换、服务重启和重新连接试验。
- Web 断线时也禁用待发消息的撤回按钮，保留队列和原有恢复流程。
- Windows 与 Linux 虚拟机互通时，断开后桌面队列仍可继续、删除和编辑。改为保留内容并禁用操作，在编辑或撤回途中掉线时提示重试，修复两处未处理的 Promise 拒绝。暂停且仍有待发项时明确标为加入队列。
- 修复外部引擎多次重启并从头编号时第三轮起的重复工具调用错误。用现有 Journal 校验索引查询历史编号并保留本轮预分配编号，不读取整段历史，截断输出仍保留原引擎调用编号。
- Windows 外部引擎的版本、登录状态及交互进程统一隐藏控制台。错误流跨块解码，避免截断中文字符。
- 修复只选外部引擎时被本机模型校验拦下的问题。引擎或服务器 Agent 只同步技能，普通会话照常同步模型选项。首次发送未被接收时，建好的会话独占恢复草稿。显示可操作的失败说明，避免把 IPC 和路径细节泄露到提示。
- Windows 全量测试出现父、子任务关闭用例超时。用夹具进入等待状态的事件触发关闭，保留请求次数、任务状态和进程退出校验，不改实际 Host 的关闭时序。
- 修复 Windows 重复启动：在设置好桌面端目录后按目录取得 Electron 单实例锁，已有实例恢复、显示并聚焦原窗口，重复进程在注册快捷键和启动 Host 之前以 0 退出。发布实测增加 Windows 锁持有断言。补记同名模型和连接测试状态的更新说明。
- 同一提交的 Linux 评测归档已在离线虚拟机生成。首次按仓库完整发布脚本在独立 Windows 源码目录构建 ZIP，核实随包组件和 Windows PowerShell 5.1 解压。保留该包作为回归基准。
- 在准备请求时固定实际提供商、连接编号和模型安装键，重试沿用原值。无定价、取消及自动标题等辅助请求都保留连接来源。统计页按同名连接分别显示和筛选，升级前明确写有中转编号的金额归并，缺少身份的旧记录不推断、不重算。
- 桌面 Markdown 回放用例等待数学与 HTML 两个动态模块真实渲染后再比对，失败保证卸载。不改变产品的渲染时序、逐帧计数或四倍降频判据。
- 桌面保存同一草稿的连接测试结果。再次获取模型按探测前版本提交状态，避免旧地址的结果覆盖新配置。修改服务地址、代理、协议或密钥会使旧状态失效，CLI 改配置同样处理。修正失焦保存与重新获取的顺序，并在保存成功时清除旧提示。
- 更新桌面 Git 进程测试。逐项校验 Windows 单进程长路径选项，超长路径仅在创建子进程时转成扩展格式，不写用户 Git 配置。
- 从 Host 的只读设置视图解析当前会话使用的模型。两个中转服务提供同名模型时按实际安装写入连接编号。恢复旧记录只在完整键指向同一安装时兼容历史提供商前缀，显式选择仍需匹配，原始记录不改写。
- 修复同一兼容协议下的同名模型在输入框折叠后都被标成 OpenRouter 的问题。按钮、悬停提示与用途从实际菜单分组取连接名。同名连接按编号排序加序号，列表和模型选择保留各自入口，不改写连接名及历史。
- 同步 Windows 便携版的文件搜索、会话恢复、文档编辑、浏览器连接、Space 收件和网页模型同步等用户可感知的改进。沿用现有候选版本，未发布。
- 修正扩展页已连接但桌面会话拿不到浏览器工具的问题。桌面启动提供浏览器能力，原有默认关闭和独立服务器的能力范围不变。每轮首个操作重验所选实例，完成、中断和失败时按会话与轮次释放连接。
- 让 Windows 浏览器助手使用当前用户的 Chrome 原生消息清单及专用命名管道。修复低精度时钟下并发请求串号、旧助手无法升级、源码编译依赖 Bash 和中文错误被截断。连接检查核对助手与扩展身份，切换时仍需在目标资料内点击确认。
- Space 窄窗抽屉的回归测试在 Windows 冷启动时可能早于异步面板加载完成。将等待限于实际成员标签出现，沿用同文件设置页等待上限。
- 收拢 Windows 上工作区、审查和自写插件 Git 进程的长路径及管道错误。工作区与审查共用 Git 调用，进程级启用长文件名并按 Windows 命令行长度拆分批量对比。Git 拒绝超长根目录时可在本地使用普通会话，显式分支或工作树请求会报错。
- Windows x64 便携包内置 ripgrep 14.1.1 及许可，构建同时校验 ZIP 与可执行文件的 SHA-256，服务校验会拒绝遗漏、替换或包外文件。Host 从独立 CLI 入口定位组件，保留显式路径与源码开发的 PATH 退路。
- 修复 Windows 超长工作区启动搜索或命令时进程异常退出。只在启动子进程时转换长路径，处理启动失败伴随的输出管道断开，不改变工具可读写范围。
- 修复「手」掉线后工具入口已隐藏、旧清单仍无法收起的问题。重连后工具重新就绪时恢复展开状态。配对的 Agent 掉线时可保留离线草稿。
- Windows 上启动终端退出后，写向已关闭管道的诊断日志会反复弹出 EPIPE。现在只停用失效的标准错误输出，主进程继续写文件日志并启动。另完成 7284 秒隔离服务稳定性验收。
- 修复搜索取消后还会尝试下一家、读页断线误报 5 MiB 超限和未读响应滞留。主动停止不重试，读到一半断线允许重试，超限与 HTTP 错误保持独立。
- 修复模型测试同时连接同一代理时遗留连接的问题。模型列表与余额请求的超时现在覆盖响应正文，丢弃错误正文会释放连接。
- 修复 Harness 选择记录测试重开同一目录后并发清理引起的 EPERM。临时根仅在创建时登记，所有记录实例关闭后只清理一次。
- 外部引擎测试中 Windows 版 CLI 在 300 毫秒前可能还没启动第二个进程，导致假阴性或未经握手就返回空模型。让 Windows 测试走原有 10 秒和 15 秒时限，增加实际握手发出且未发用户消息的断言。独立 Host 断连重启测试使用统一冷启动等待。
- 修复恢复订阅后列表显示「还没收到过」和静置时相对时间停止。启动回放在现有读取中恢复各匹配订阅最近的 stored 时间，包括已停用和同一事件命中的次订阅。Space 看板、动态、名册记录、订阅收件和预览复用页面可见时钟。
- 校正定时订阅检查与预览相差 8 小时的显示。检查结果使用订阅时区和日期，事件保留 UTC。无效时间直接提示，避免极大间隔显示 NaN，旧表单检查晚到后不能覆盖新配置。
- 修正 Windows 测试对 Ctrl+C 的模拟。`child.kill` 会直接终止子进程，改用测试专用 IPC 投递 SIGINT，保留真实 CLI 的中断、收尾和退出处理。六组 Host 测试共用启动和提前退出诊断，Windows 冷启动等待额外 20 秒，不改业务时限。
- 在无构建产物的中文路径中复现正常关窗后 `pnpm dev:log` 报失败。监督器改为按 Electron 的退出结果判定，旧日志清理只匹配开发日志格式，保留独立主进程等日志。
- Windows 根测试默认串行启动重型进程和工作区套件，按实际 Git 与 PowerShell 执行时间设置 Vitest 默认时限。修正按需初始化的插件仓库断言，打包脚本和 TLS 测试复用 Git for Windows 自带工具，校验脚本缺参数时的实际错误。
- 修复本机入口从标准输入分块读取中文、表情时出现替换字符。命名管道回环实测随包 Electron 和 Windows 命令入口。
- 修复正常退出把曾打开的会话都标成刚更新。日志收尾种子仍保留真实时间、推进序号，Runtime、增量客户端、转录和列表共用活动判断。旧列表投影按会话分批重建，保留用量游标。
- 修复桌面和 Web 的会话时间在列表静置时停留于「刚刚」。同一页面只共用一个分钟计时器，隐藏时暂停、恢复即同步，行只订阅显示文字。桌面时间视图按本地日期跨日重新分组。
- 让 Windows 的文档检查直接用 Git for Windows 执行并传递退出码，不触发系统的 `.sh` 打开方式。安装器测试使用同一套工具，处理原生路径分隔符、换行参数、归档文件名和测试命令查找顺序。安装器本身未改动。
- 修复 Windows 运行 nono 与 Seatbelt 内存用例时混入实际盘符的问题。仅测试中对模拟的 POSIX 目录使用对应的路径规则，临时配置仍在真实目录写入、读取和清理。Windows 的 X_OK 只检测存在，保留 POSIX 上原有的可执行位校验。
- Web 在配对后先订阅再读取模型，收到模型变更只更新对应服务的描述。新建会话与模型菜单读取同一份状态，旧连接和乱序回包不覆盖新结果，保留实时审批、运行状态和设备上的名字。
- 修正 Web 示例里已经移出 Host 配置的两个字段，补上 Windows 运行命令与演示模型准备步骤。长中文服务器名在 320px 宽的会话页会挤换行，现保留完整状态词、只截断名字。区分同源托管和独立多主机部署，补记回环地址上的页面缓存和升级。
- 修复从归档取回 Space 后空信箱的成员和协调 Agent 仍显示「停住」的问题。恢复投递后在写队列外按会话状态刷新，不用发送新消息来纠正界面，保留未读结果。
- Windows 的 Host 进程验收改用实际 PowerShell 工具与回环模型。服务测试按实例组先等待每次重启的进程退出，再回收临时库，补上启动中断清理用例和跨系统路径断言。仅放宽 Windows 多次冷启动用例的总预算。
- 修复仓库迁移检查在 Windows 解析盘符、空格和中文的问题，统一路径分隔符，除缺失目录外读取异常不再静默忽略。开发部署复用 pnpm 入口。将插件源码测试改为异步复制，避免 Node 22.24 在中文 TEMP 递归 cpSync 时直接退出。
- 上下文面板的命令统计纳入本机与借用的 PowerShell。本机按调用记一个 pwsh，不解析脚本，借用只计总数。上下文索引版本升至 7，旧索引随读取重建。
- 补回独立挂载桌面根组件时的工作区读取，启动入口已提供结果时不重复请求。右侧标签栏在侧聊标题异步变长、标签更换或窗口缩窄后露出活动标签的收起按钮，停止消息在桌面显示「已停止」。
- 修复 Windows 上评估子进程 UTF-8 分块出现乱码，以及临时 Docker 配置关联已有 contexts 需特权的问题。测试用 Node 启动本地替身进程并通过真实管道验证输出和取消，保留插件构建失败的诊断信息。
- Windows 的主窗口在本机服务加载时显示启动状态。首次连接结束再加载会话，启动中主动关闭不产生缺少服务的错误。缩窄对话栏时优先截断分支名，保留工作树和权限控件的单行显示。
- 修复 Windows 中状态读取与临时文件替换冲突导致的间歇性 EPERM。自进化状态按文件串行化，工作区配置、文档和写文件工具只在短暂占用时重试最终替换。延迟保存用户文件前复核路径和元数据，失败后回收临时文件。
- 修复 Windows 文档目录不可解析时桌面在创建窗口之前静默退出的问题。保留可用的重定向文档目录，否则回退到与桌面 Host 同名的工作区。启动异常提示用户并以非零状态退出。
- 修复打开工作区环境时变更计数仍用旧快照的问题，隔离已过期请求的返回值并显示读取失败。移除输入框上没有菜单内容也没有操作的审查省略号。
- 让 PowerShell 前台摘要识别 CLI 已继承的外层隔离，标记与 Bash 一致。修正 Windows 的 CLI 主目录、配置路径、后台任务报错和权限断言，Runtime 改用平台实际 shell 及工具文本、Git 原生工作树路径与按需仓库初始化。
- Markdown 文档编辑时统一草稿的换行表示，暂存和保存时保留文件首个换行符及 UTF-8 BOM，避免 Ctrl+S 将 CRLF 整篇转换为 LF。
- 统一文件工具和插件复制清单在 Windows 的相对路径格式。grep 只转换文件名，不再把工作区绝对路径放进正文，保留命中内容的反斜杠。搜索错误与无匹配分开，启动 ripgrep 隐藏控制台窗口。目录链接夹具使用本机联接，工作树测试固定样本换行。
- 修正统计页命令汇总与未知用量费用。Windows 的 pwsh 也计入命令执行，保留显式零价，辅助模型及子 Agent 无已知美元费用时显示「费用未知」。会话搜索支持无引号中文词前缀，保留引号精确搜索和统计筛选原语义。
- Windows 服务进程测试改为套件结束后清理临时目录，避免早于 SQLite 和连接关闭的清理钩子报文件占用；目录写入失败按平台核对错误码，审批中断夹具用文件 URL 加载。单独复跑 50 项通过，测试进程正常退出。

- 在 PATH 仅含 System32 的 Windows 10 下复现启动报错和插件页读取失败。桌面启动器与独立 Host 共用写锁探测，改用系统目录下的 PowerShell，保留进程启动时刻验证，冷启动上限改为 8 秒。新用户只读查看插件和历史时不再建仓，首次编辑仍由 Git 初始化，已有仓库保留修复流程。会话持久化 64 项通过。重建默认 Harness 后实机复开旧数据，插件 78 个，空自写插件包、空历史和 6 个随包技能均可读。

- 第七轮在原分支继续做分发前验收。解压包实机复现聊天中的盘符链接、中文空格绝对路径和反斜杠行内路径不可点。修复聊天与文档的路径解析、图片定位和文件打开提示。Markdown 保留行号定位，普通本机文件按系统关联打开，远端仍在应用内预览。
- Windows 10 上的基线 ZIP 通过 13 项原生验收。使用独立数据、系统 PowerShell 5.1 和回环模型，从空配置添加两个模型和中文工作区。停止流式回复后切换到重建的渲染层，旧会话的盘符链接打开中文文档并选中第三行，反斜杠路径打开对应子目录中的报告。暂停队列只在手动继续后发送一次。Markdown 相关 22 份测试共 512 项通过。

- 第六轮验证远程连接对 Windows 的依赖。修复连接插件使用固定 Unix SSH 路径、系统环境变量大小写和找不到系统客户端时的提示。原生测试只加载临时配置，在连接和登录前结束，未连接用户服务器。

- 第五轮实机复现缺少 Git 时普通和 Agent 本机会话都无法发送。工作区按错误码识别缺失，只有未要求分支的本地会话可以继续。顶栏按实际 Git 能力呈现，图片结果和预览隐藏存储 UUID。扩展解压包回归并在无开发工具的 PATH 下复测。
- Host 将随包 Python 入口传入沙箱资源，AppContainer 按需复制核心运行时并提供给受限进程。验证两种 PowerShell、中文文件、失败丢弃和清理。Windows 工作区目录测试使用目录联接，不需要放宽系统配置。

**Scope**　桌面与 CLI Host、命令工具、运行时、会话存储、脚本和工作流。

- 修复 Windows 开发日志与子进程、包路径判定、目录同步、Host 管理目录和文件占用。浏览器助手在 Windows 使用可执行文件扩展名并处理退出后的短暂锁定。
- 新增独立的 PowerShell 工具及 Windows 沙箱后端，由执行端选择解释器，沿用共享任务、输出和审批机制。旧会话仍可回读。远程 PowerShell 预览与 Bash 采用相同的长度和脱敏约束。
- 使包边界和应用类型检查在 Windows 实际运行。CI 增加三端原生检查，候选发布验证解压制品，生成双语变更说明及校验文件。
- 为 Windows 和 Linux 恢复原生窗口按钮，限制首窗大小。根据客户端平台显示快捷键和文件管理器名称，接通新建会话快捷键与文件定位。更新未配置模型、PowerShell 工具和便携版更新入口。
- Windows 桌面使用系统播放器处理英语学习音频。修复首段播放前停止仍发声的竞态，隐藏会话进程探测窗口。补充桌面回归与原生音频检查，修正 IPC 审计路径、流式事件夹具和 Git 超时后的文件占用。
- 通过桌面读回随包 CLI 的 PowerShell 拒绝记录，发现 Windows 未登记工作区在侧栏被显示为完整路径。按路径样式解析末段名称，保持本地与远端的会话分组键不变。桌面全量回归 3,726 项通过、7 项跳过，追加路径修复后定向复测 188 项通过。

- 第二轮修复紧凑面板遮住导航、设置项滚出视口、插件提示遮挡入口、分隔条无法吸附和窄窗覆写分栏偏好。补齐输入法合成边界、Windows 快捷键录制和配对存储提示。
- 解压 UI2 后通过 Computer Use 验证拖动、方向键、缩放、真实拼音选词、草稿隔离和重启。新增[可重复的布局检查](../../FRONTEND_VERIFICATION.md#可复现的桌面布局检查)，分开记录[实机与浏览器模拟结果](../../exec-runs/20261214-windows-v020/ui-acceptance.md)。

- 第三轮修正 Bash 对隔离环境的错误承诺，普通请求在没有可用后端时明确提示沙箱外单次执行。修正前台取消返回非零退出的问题，补充真实 Git Bash 工具的审批、中文路径和退出码原生回归。见[第三轮结果](../../exec-runs/20261214-windows-v020/execution-summary.md#12-月-15-日第三轮命令和沙箱验收)。

- 第四轮按用户要求在 Windows 停止探测、注册和展示 Bash，保留旧记录与 Unix 行为。修复直接运行包内 CLI 时的沙箱定位，补齐测试包本机入口文件，原生测试覆盖 CommonJS 入口及终端选择。
- 修复搜索源和插件开关互相覆盖、搜索设置在挂载后不生效、图片服务回环地址校验不一致。修复外部引擎路径大小写和批处理启动异常、Windows 浏览器助手原子替换时的短暂占用。补充 Windows 进程夹具与真实桌面前后台停止验收，详见[第四轮结果](../../exec-runs/20261214-windows-v020/windows-acceptance.md)。

### 🧠 Design Intent (Why)

解释器由执行命令的机器决定。把系统特有操作收在 Host、插件与少量文件系统适配处，保留 Unix 的同步、进程和沙箱语义。跨平台单测验证规则，原生用例验证真实文件系统、子进程和 Electron 行为。

首轮 Windows 本地构建、类型检查、lint、包边界、契约矩阵、受影响套件和源码 6 项原生测试通过。当时的本地预览 ZIP 解压后 7 项原生回归通过，包括浏览器助手的实际安装和运行。后续独立成品的范围与结果见本页追加记录。

追加 Windows 10 22H2 家庭版复测。验收脚本原来直接调用 `pwsh.exe`，在系统只有 PowerShell 5.1 时误报失败。改为复用 Host 探测并验证 5.1 与默认审批。Windows CI 仍要求两个版本都可运行。MXC 强制测试在当前设备上因缺少 PSEC 能力而失败。追加独立 AppContainer 插件后，系统 5.1 和便携版 7 均已在受限进程中执行成功。验证临时副本回写、父子进程、禁止网络、取消与超时。修复 PowerShell 临时目录授权冲突，补测实际打包的 Harness。当时解压包 9 项原生验收全部通过，后续扩展至 17 项，详见[执行摘要](../../exec-runs/20261214-windows-v020/execution-summary.md)。

使用独立数据启动解压包。通过 Computer Use 验证中文工作区、会话与搜索、编辑保存和定位文档、重启恢复、缩放及主题。调用官方 DeepSeek 验证中文回复、读文件、停止生成和 Space 成员会话。测试连接在结束后移除。后台命令的取消、超时、父子进程释放及一次性许可由独立程序验证，未代替用户点击审批。

### Unverified & Leftovers（未验证与遗留）

- 第五轮网页接口和图片响应为回环模拟。未测试 Python 可选扩展层，普通用户缺少文件符号链接权限的 4 项测试跳过。
- 未实测系统 DPI 变更、多屏切换、Win 键全局组合和所有输入法。旧版已误录为 Ctrl 的 Win 组合需重录。

- Windows 10 已验证 AppContainer 离线执行与无后端时的审批，未验证支持 ProcessContainer 的环境。禁止写入规则在 Windows 收紧为读写禁令，需检查 Git 兼容性，已登记到[技术债追踪](../../exec-plans/tech-debt-tracker.md)。
- macOS 实机和两台物理设备间的交互仍未验证。Linux x64 与 arm64 评测 CLI 已在隔离虚拟机实际运行，Windows 与本机 Linux 虚拟机间的配对、文件往返和恢复已验，不代表公网服务器或物理跨机环境。
- 桌面已实按命令拒绝并查看后台活动，单次允许由测试客户端操作，未实按「允许」。外部引擎使用合成程序，Chrome 使用合成扩展，真实账号、浏览器扩展授权、第三方插件和付费媒体服务仍未验。
- Windows 便携包未签名，使用 ZIP 手动更新。EXE 属性仍保留 Electron 名称与 45.2.3 版本，应用和清单为 `0.2.0-rc.1`，已登记技术债。完整本地包现已包含同一源码的两种 Linux 评测 CLI。本机验收阶段仅本地提交。后续 PR 的三端 CI 以远端检查为准，未调整必需检查或发布。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/settings/use-settings.ts`、相邻 Hook 与资源设置测试、设置页和资源监控规范。
- 桌面编辑器、任务队列与 IPC 校验，Web 会话观察，客户端投影缓存，任务契约、投影、调度与 Host 提交，相关回归测试及使用说明。
- Windows 验收表、清单与本记录，新增重发冲突复验步骤。
- 桌面资源监控、主窗口生命周期、资源占用设置、悬浮窗页面与测试，资源监控规范和更新记录。
- 共享包文件引用验证与测试、会话模式说明和更新记录。
- 桌面 App、运行目标、会话侧栏和输入区，Host 会话和写入入口，共享主目录识别及对应测试、设计说明和更新记录。
- Windows 分发前功能验收清单和 Windows 10 功能验收表。
- `packages/host/agent-host/src/{chat-attachments,uploads,server,plugins/tasks}.ts`、`packages/util/shared/src/host-protocol/index.ts`、`packages/client/client/src/host/client.ts`、`packages/context/context-engine/src/conversion.ts`、`apps/desktop/src/main/remote-hosts/submissions.ts`、对应测试与模式规范。
- Windows 验收清单与实测记录。
- `packages/context/{context-engine/src/compaction,context-compaction/src/test/compaction.test}.ts`、上下文压缩和分隔线规范。
- `packages/sandbox/sandbox/src/node-ports.ts` 和 Windows 验收表。
- `apps/desktop/src/main/test/ipc-guards.test.ts`。
- `packages/english-learning/english-learning/src/service.ts`、`apps/desktop/src/renderer/components/extensions/EnglishLearningCapability.tsx`、生命周期与操作测试、设计文档。
- `apps/desktop/src/main/{transfers,remote-hosts/desktop-adapter}.ts`、桥接和分块传输测试、语音设计文档。
- `apps/desktop/src/renderer/components/settings/SpeechService.tsx`、语音状态测试和设计文档。
- `apps/desktop/src/renderer/components/settings/{SpeechService,sections/ToolsSection}.tsx`、语音页面样例、测试和设计文档。
- `apps/desktop/src/main/{index,service}.ts`、`scripts/test/desktop-forwarding.test.mjs` 和 Windows 使用说明。
- `packages/skill/skill/src/{skill-file,discovery,fixed-renderer-skills}.ts` 与列表测试、Skill 加载设计。
- `packages/context/context-engine/src/registry.ts`、`packages/context/prompt/src/skills/contributor.ts`、上下文集成测试。
- CLI 的两条 Host 启动路径、`@actspace/skill`、`@actspace/prompt` 的轮次缓存和测试。
- `packages/skill/skill` 文件发现与安装、`SkillsSection.tsx` 及相关测试和说明。
- Windows 验收表的分发前复核和运行记录，Windows 执行清单。
- `scripts/desktop-dev.mjs`、`scripts/test/dev-process-runner.test.mjs`、根 `package.json` 和 `README.md`。
- 根 `package.json`、`scripts/test/run-steps.test.mjs`、`README.md`、`docs/CICD.md`。
- `packages/sandbox/sandbox` 的本机进程端口、类型、Windows 编译脚本、监督进程和文档，`apps/desktop/package.json`、`scripts/test/platform.test.mjs`、Windows Shell 规范和发布说明。
- `packages/client/client/src/live/run-state.ts`、桌面 `App`、`LiveRunsProvider`、`DesktopSessionBridge` 和队列、观察集合测试，前端会话数据流规范和发布说明。
- `apps/desktop` 的桌面连接、主进程桥、任务观察、断线提示、模拟实现和测试，`packages/util/shared` 的桥契约、路由和说明，`scripts/test/desktop-forwarding.test.mjs`、服务边界与输入框规范、发布说明。
- `packages/im/subscription/src/service.ts`、`test/service.test.ts`、包说明和更新日志。
- `packages/{util/shared,im/{subscription,im-github,im-email}}`、渠道表单与测试、渠道设计和更新日志。
- `apps/desktop/src/renderer/components/settings/channels/ChannelsPage.tsx`、`test/channels-page.test.tsx`、渠道设计和更新日志。
- `packages/im/subscription` 的事件索引、接收流程、渠道测试与说明，订阅及渠道设计、更新日志。
- Windows 验收计划、实测记录和本历史。
- 会话预览类型与 Host 实现、`apps/desktop/src/renderer/components/settings/ShortcutSettings.tsx`、Host 协议及快捷键查询测试、设置规范和发布记录。
- `apps/desktop/src/renderer/components/WorkbenchLayout.tsx`、`test/workbench-responsive.test.tsx`、工作台布局规范和发布记录。
- `apps/desktop/src/renderer/components/markdown-common/paths.ts`、通用、编辑器及聊天三处测试、Markdown 规范和发布记录。
- `apps/desktop/src/renderer/components/{ConversationView,ConversationTurnRail,conversation/TurnNavigator}.tsx`、轮次导航回归与规范。
- `apps/desktop/src/renderer/components/settings/channels/{ChannelForm.tsx,channel-form-model.ts}`、`test/channels-page.test.tsx` 和渠道设计。
- `scripts/prepare-windows-sandbox.mjs`、`scripts/test/desktop-release.test.mjs`、`docs/CICD.md`。
- `apps/desktop/src/main/service.ts`、`scripts/test/desktop-forwarding.test.mjs`、可靠性说明与发布记录。
- `packages/core/{agent,agent-loop,agent-service}`、`packages/util/shared/src/runtime-v2`、`packages/background-tasks/background-tasks`、后台任务设计和发布记录。
- `packages/{im/subscription,util/shared}`、`apps/desktop/src/renderer/components/space/model/space-store.ts`、两端回归测试、Space 设计与发布记录。
- `apps/desktop/src/renderer/components/right-panel/{TaskStopFooter,BackgroundTasksPanel,SubagentsPanel}.tsx`、对应测试、后台任务规范和发布记录。
- `apps/desktop/src/renderer/components/{right-panel/BackgroundTasksPanel,messages/BashRunBlock}.tsx`、`test/background-tasks-panel.test.tsx` 和后台面板规范。
- `apps/web/src/ui/{Toast.tsx,test/ui.test.tsx}` 及 Web 规范记录常驻提示的关闭行为。
- `apps/web/src/app/{Layout.tsx,test/Layout.test.tsx}`、`pages/session/{Composer,ComposerBox,test/Composer.test}.tsx`、`ui/SendButton.tsx`、Web 规范和更新记录。
- `docs/exec-runs/20261214-windows-v020/windows-acceptance.md` 和验收清单补充制品校验、流式会话及跨系统记录。
- `apps/web/src/pages/session/` 输入框、队列、测试和 Web/PWA 客户端规范。
- `apps/desktop/src/renderer/` 下 App、Composer、MessageQueueTray、ComposerToolbar 与三组测试，聊天输入框规范和发布说明。
- `packages/external-engine/engine-runner/` 执行器、回归与说明，`packages/session/session-journal/` 只读调用编号查询及规模测试。
- `packages/core/runtime/src/harness/engine-probe.ts`、`packages/external-engine/engine-driver/` 进程、用例和说明。
- `apps/desktop/src/renderer/` 下 Composer、输入框类型、发送与错误提示、会话网关和对应测试，聊天输入框规范、Space 界面规范和发布记录。
- `scripts/test/host-subagent-drain-process.test.mjs` 覆盖子任务先到达或冷启动较慢的两种顺序。
- `apps/desktop/src/main/{index,main-lifecycle,verify-desktop}.ts`、`apps/desktop/src/main/test/main-lifecycle.test.ts`、`docs/RELIABILITY.md`、`docs/releases/feature-release-notes.md` 记录单实例处理与验证。
- Windows 验收清单与执行记录。此次只记录实测，未提交归档、缓存或虚拟机。
- `agent-host`、`llm-service`、`agent-loop`、`prompt`、`tool-image-inspection`、`shared`、`stats-read-model`、`client` 的请求与统计投影，桌面统计页和三个设计文档。
- `apps/desktop/src/renderer/test/chat-markdown-throttle.test.tsx`。
- `apps/desktop` 的模型设置、主进程 IPC 与对应测试，`packages/util/shared` 模型输入，`packages/llm/llm-service` 和 `packages/settings/settings` 的连接写入与测试。
- `scripts/test/desktop-service/run-git.test.ts`。
- `packages/core/runtime/src` 的模型选择、设置视图与会话测试，`scripts/test` 的桌面服务用例和启动夹具。
- `apps/desktop/src/renderer/{model-option-groups,target/use-model-catalog,components/{composer,settings/models},test}`、聊天输入框和设置页规范覆盖模型分组、切换和用途显示。
- `docs/releases/feature-release-notes.md` 记录 12 月 16 日复验过的用户可见变化。
- `apps/cli/src/runtime-v2/host.ts`、`packages/workspace/workspace`、`packages/browser/tool-browser`、`scripts/test/desktop-service.test.mjs` 及浏览器集成设计。增加真实服务模型请求、首次操作、取消与会话终止回归。
- `browser-bridge/apps/cli`、`browser-bridge/go.work`、`packages/browser/tool-browser`、浏览器打包和校验脚本、`scripts/test` 及工作流。同步助手文档、集成设计与 CI 说明，Windows 制品检查两份依赖许可证。
- `apps/desktop/src/renderer/test/space-entry.test.tsx` 的窄窗口右栏异步断言。
- `packages/workspace/workspace` 的 Git 调用、审查引擎和 worker、会话准备及回归测试，以及 `packages/harness-evolution/harness-repo` 的 Git 调用、测试和两包 README。
- Windows 搜索组件涉及 `scripts/agent-cli/{fetch-ripgrep.mjs,ripgrep-version.json}`、`scripts/{release-package.sh,verify-service-package.mjs}`、`scripts/test/{fetch-ripgrep,platform}.test.mjs`、`.github/workflows/release.yml`、`packages/host/agent-host` 的路径解析、测试及 README，以及 `docs/{CICD,REPO_COLLAB_GUIDE}.md`。
- `packages/fs/tool-fs-search` 和 `packages/sandbox/sandbox` 启动代码、测试及 README 补充长工作区、缺少程序和启动失败。
- `apps/desktop/src/renderer/{components/settings/hosts/HostServerRow.tsx,test/host-settings-hands.test.tsx}`、设置页规范 §9 补充断线与重连场景。
- `apps/desktop/src/main/{index,main-lifecycle,test/main-lifecycle.test}.ts`、`docs/RELIABILITY.md` 收敛早期错误与可选日志镜像，覆盖同步和异步管道写错。
- `packages/web/tool-web/{README.md,src/node-ports.ts,src/test/interruptions.test.ts}`、`docs/design-docs/tool-system/agent-web-tools.md` 同步搜索、读页的取消、释放、超限和重试契约。
- `packages/llm/llm-service/{README.md,src/provider-{network,proxy}.ts,src/test/provider-{network,proxy}.test.ts}` 核对共享代理、初始化失败重试、关闭、正文超时和错误收尾。
- `packages/harness-evolution/harness-control/src/test/selection-store.test.ts` 调整临时目录的所有权登记和释放顺序。
- `packages/external-engine/engine-driver/src/test/driver.test.ts`、`scripts/test/host-process.test.mjs` 补强引擎协议与打包后断连恢复测试。
- `packages/im/subscription` 事件回放、状态初始化、文档和恢复用例，桌面 `space` 的相对时间、订阅行与预览，Space UI 规范与静置测试。
- `packages/im/im-schedule`、桌面 `space/settings` 订阅表单、校验和时间预览、Space 设置测试及前端规范同步。
- `scripts/test/fixtures/{cli-interrupt,host-start}.mjs`、CLI 和六份 Host 进程测试、`docs/CICD.md` 标出 Windows 冷启动和控制台信号边界。
- `scripts/desktop-dev.mjs`、`scripts/test/dev-process-runner.test.mjs`、可靠性和存储设计文档更新了开发退出与 48 小时日志保留约定。
- `scripts/run-{script-tests,tests}.mjs` 及 `scripts/test/{run-steps,plugin-edit-process,prune-deploy-dir}.test.mjs`、`agent-host` 的 `tls.test.ts` 和 `docs/CICD.md`。
- `packages/local-entrance/actspace-cli/src/index.ts` 与 `src/test/cli.test.ts` 切换为流式 UTF-8 解码，覆盖超长输入。
- `shared/runtime-v2/session-events`、`runtime/projection/durable-session`、`client/sessions/session`、`session-journal/transcript`、`stats-read-model` 列表投影与同步及邻近用例，事件与投影设计说明。
- `packages/client/client/src/sessions/session-clock.ts` 和导出、包说明与测试，桌面 `sidebar` 的时间分组和行、Web `pages/sessions` 的列表模型和行及相邻用例、两端前端规范。
- `scripts/{run-bash.mjs,test/agent-cli-release.test.mjs,test/run-steps.test.mjs}`、根 `package.json` 和仓库协作指南。
- `packages/sandbox/{posix-test-paths.ts,sandbox-nono/src/test/{backend,binary}.test.ts,sandbox-seatbelt/src/test/backend.test.ts}` 及验收记录。
- `apps/web/src/{connection/host-link.ts,connection/hosts-store.ts,connection/test/hosts-store.test.ts,sessions/create-session-with-message.ts,test/helpers/fake-session.tsx}`、Web / PWA 客户端规范和验收记录。
- `apps/web/{README.md,dev-host.config.example.json,src/pages/session/{SessionDetail.tsx,test/SessionDetail.test.tsx},src/pwa/register.ts}`、`scripts/test/host-process.test.mjs`、Web / PWA 客户端规范及验收记录。
- `packages/space/space` 的服务、说明与 admission、service 测试。
- `scripts/test` 下桌面服务、Host 工具和阻塞恢复、V3 手夹具，以及站点 Markdown、后台任务、技能与名册的跨平台测试。
- `scripts/check-package-cutover.mjs`、`check-v2-legacy-removal.mjs`、`dev-deploy.mjs`、对应脚本夹具与插件源码、开发目录及下载归档测试。
- 统计读模型的 `context-history-projection.ts` 和 `context-history-version.ts`、共享上下文定义、桌面命令统计与前后端回归用例、统计包 README 和 Context 面板规范。
- 桌面 `App.tsx`、`render-message.tsx`、`RightPanelTabStrip.tsx`、对应回归用例与右侧面板规范。
- `packages/harness-evolution/harness-evaluation/{README.md,src/docker.ts,src/process.ts,src/test}` 与 `plugin-manager/src/test/agents.test.ts`。
- `apps/desktop/index.html`、`src/main/{index,remote-hosts/desktop-adapter,test/service-bridge.test}.ts`、`src/renderer/{main,App,components/composer/ComposerStatusRow}.tsx`、对应测试及前端 bridge 和工作树规范。
- `packages/util/shared/src/{file-replacement,index,test/file-replacement.test}.ts`、`packages/harness-evolution/harness-engineer`、`packages/workspace/workspace`、`packages/fs/tool-fs-write` 和对应 README、测试。
- `apps/desktop/src/main/{app-paths,index,test/app-paths.test}.ts`、`apps/cli/src/runtime-v2/seed-home.ts`、`packages/util/shared/src/home-layout.ts`、`scripts/test/platform.test.mjs`。
- `apps/desktop/src/renderer/{components/{composer/ReviewStrip,workspace/WorkspaceChromeControls},test}`、环境与输入框规范和技术债表。
- `apps/cli/src/test`、`packages/shell/tool-pwsh`、`packages/core/runtime/src/{space-acceptance.test.ts,startup/context-texts-boot.test.ts,test/tool-boundaries.test.ts}`、`scripts/test/desktop-service/remote-host-ssh-cancel.test.ts`
- `apps/desktop/src/renderer/components/right-panel/{RightPanelContext.tsx,docs/docs-draft-store.ts,docs/use-docs-draft.ts}`、`apps/desktop/src/renderer/test/docs-panel.test.tsx` 和文档面板规范
- `packages/{fs,util/shared/src/path-containment.ts,harness-evolution/harness-repo,workspace/workspace/src/test,core/tool-runtime/src/test}` 和工具插件边界文档
- `packages/{stats/stats-read-model,util/shared}`、`apps/desktop/src/renderer/{components/usage,components/sidebar,components/UsageStatisticsPage.tsx,test/usage-statistics-page.test.tsx}`、存储设计、会话栏和统计规范
- `scripts/test/{service-domains,v2-member-approval}.test.mjs`
- `packages/session/session-persistence-jsonl/src/process-start.ts`、`packages/harness-evolution/{plugin-manager,harness-repo}`、上述包的回归测试、`scripts/test/platform.test.mjs`、自写插件仓库设计和 Windows 验收表
- `apps/desktop/src/renderer/components/{files,markdown-common,markdown-editor,messages/markdown}` 及对应测试

- `packages/connections/connections/`、`packages/util/shared/src/child-process-env.ts`、`apps/desktop/src/renderer/components/settings/hosts/host-copy.ts`

- `packages/workspace/workspace/`、`packages/sandbox/sandbox/`、`packages/context/prompt/`

- `packages/settings/settings/`、`packages/web/tool-web/`、`packages/image/tool-image-generation/`、`packages/external-engine/`、`browser-bridge/apps/cli/`
- `packages/shell/tool-shell/`、`packages/shell/tool-pwsh/`、`packages/sandbox/sandbox-windows/`、`packages/sandbox/sandbox-appcontainer/`、`packages/core/runtime/`
- `packages/host/agent-host/`、`packages/browser/tool-browser/`、`packages/session/`、`packages/composition/cordis-adapter/`
- `apps/desktop/`、`apps/cli/`、`apps/site/`、`apps/web/`
- `scripts/test/platform.test.mjs`、`scripts/desktop-release.mjs`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`
- `scripts/acceptance/desktop-layout.mjs`、`docs/FRONTEND_VERIFICATION.md`
- `scripts/check-ipc-channels.mjs`、`scripts/test/desktop-service/`、`docs/design-docs/`、`docs/exec-runs/20261214-windows-v020/`
