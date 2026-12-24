# Changelog

## 0.4.8

- 兼容 DSH 0.4.0-alpha.1：移除 `engines.dsh` 及 `@deepseek-ai/dsh-*` 的 peer 版本声明，不再做 DSH 版本门禁；同步放宽 `@deepseek-ai/schemastery` 的 peer 声明。

## 0.4.7

- 新增：`confirmScope` 审批频次设置（设置页「角色与确认 → 审批频次」），解决每次写/删/执行都弹一次审批的问题（Issue #7）。`tool`（默认）= 同一工具在本会话确认一次后不再弹窗；`session` = 本会话任意一次高风险确认后不再弹窗；`each` = 保留旧的每次确认。切换档位立即清空已记住的授权，新会话从零开始。
- 新增：`ugreen_file_delete` 支持 `paths` 数组批量删除，一次调用删多个文件，配合 `confirmScope=tool` 把「删 N 个文件弹 N 次」降为 1 次；批量时逐条执行，单条失败不中断，返回每条的 ok/error 便于只重试失败项。`path` 与 `paths` 二选一，单条时保持原有扁平返回。
- 修复：审批门在「完全权限」档（approval: never）下改为返回准确原因（宿主不弹窗），不再落进 `approval.request` 得到含糊的拒绝结果。
- 优化：审批门直接通过 `approval.request` 询问并读取结果，因此能真正记住「用户已允许」；无审批通道时仍退回 `ask`，保持 fail-closed。
- 测试：新增审批频次（按工具记住、跨工具仍询问、按会话隔离、拒绝/取消分支）与批量删除（逐条调用、计数、单条失败继续）回归用例；smoke 17 项、unit 120 项全绿。

## 0.4.6

- 兼容 DSH 0.3.0-alpha.1：新增 `engines.dsh` 声明 `>=0.1.0-0 <0.4.0-0`，并放宽 `@deepseek-ai/dsh-tools` / `@deepseek-ai/dsh-typert-protocol` peer 到 `^0.3.0-alpha.1`，修复插件在 0.3 运行时被 `incompatible-version` 拒绝加载。
- 补充 `@deepseek-ai/schemastery` 的 3.20 预发布分支声明，与当前运行时使用的 3.20.0-alpha.4 对齐。

## 0.4.5

- 修复：`ugreen_file_write` 无法新建文件。后端 `WriteFile` 没有 CREATE 模式（目标不存在时返回业务码 1302），新建现在改走独立的 `CreateFile` RPC，并用 `exclusive=true` 防止 CreateFile 的“同名自动改名”行为产生 `xxx(1).txt`；append 模式的新建分支同样修复，覆盖已有文件仍走 `WriteFile`。
- 修复：`ugreen_file_move` 的 `copy` 参数与 `CpMovePath.type` 语义相反：后端 `type=true` 是移动、`type=false` 是复制。默认“移动”不再实际执行复制，`copy:true` 也不再移走源文件。
- 修复：`ugreen_file_read` 对非 UTF-8 二进制（如 0xAB）误判为可打印文本，返回替换字符而非 base64；现在用 UTF-8 往返校验判定是否按文本返回。
- 修复：`ugreen_file_chtimes` 只提供 atime / mtime 之一时，缺失的一侧会被后端写成 0（1970）；现在单侧修改会先 `Stat` 读取原值再一起提交，缺少读取权限时给出明确错误。
- 修复：`ugreen_file_tag_list` 的 `getUserTag` 固定传 `value:0` 导致永远返回空列表；新增 `uid` 参数（默认 1000）并恢复正常列表。
- 修复：`ugreen_network_info` 的 `GetIfaceList` 传空串导致网卡列表永远为空；改传 `all` 并解包为数组。
- 优化：`ugreen_storage_info` 的 PoolList / VolumeList 权限不足时降级返回磁盘信息，不再整单失败。
- 修复：补齐 `ugreen_storage_info`、`ugreen_task_metrics`、`ugreen_docker_check`、`ugreen_network_info`、`ugreen_system_info`、`ugreen_file_tag_link` 的多权限声明，403 提示会列出全部相关权限；`capabilities.isReady` 改为工具级回退，避免一个代表读 RPC 被拒就把同组不同权限的工具全部隐藏。
- 修复：`ugreen_system_info` 移除 OpenCLI 不暴露的 `GetDeviceBasicInfo` / `GetSystemInformation` 调用，只返回可用的系统版本、型号与更新状态，描述不再承诺序列号/固件详情。
- 优化：`ugreen_storage_smart` 解析 `common.SingleString` 中的 JSON，`ugreen_docker_image_list` 解包 `result` 数组。
- 调整：`ugreen_file_mkdir` 的 `makeAll` 与 `ugreen_file_share_mkdir` 的 `enableRecycle` 默认值改为与 CLI 一致的 false。
- 测试：新增新建/覆盖/追加/竞态回退、move/copy 方向、二进制读取、chtimes 单侧修改、标签列表与网卡列表、权限声明与能力回退、系统信息/输出形态/默认值回归用例（unit 114 全绿），并在真实 NAS 上完成新建、覆盖、追加、移动、复制与时间戳验收。

## 0.4.4

- 优化：按绿联官方公告，将插件文案中的「UGOS Pro」统一为「UGOS」。

## 0.4.3

- 修复：`ugreen_file_rename` 的 newName 未过目录白名单，`../` 可把文件改名到白名单外，现在与源路径一并校验。
- 修复：流式调用对端干净关闭但未收到 STATUS 帧时，不再把部分结果当完整结果，改为明确报错。
- 修复：能力探测全部网络失败时不再误报「已连接」，authState 标记 unknown 并允许重试探测。
- 修复：protobuf 编码不依赖 catalog 的 mapEntry 标志，repeated MESSAGE 收到普通对象一律按 map 编码；未知消息类型直接报错，不再静默发空请求。
- 修复：设置页「测试连接」改测表单当前值（地址/令牌/超时/证书校验），未保存的新令牌也能验证。
- 优化：OpenCLI HTTP 请求启用 keep-alive 连接复用，聚合类工具不再重复 TCP/TLS 握手。
- 优化：裸主机名不在本地 DNS 且非有效 UGREENlink ID 时，报错说明两种情况并提示改填 IP。
- 优化：`ugreen_task_metrics` 无效 metric 直接报错；文件写入描述注明 append 非原子、避免并发追加。
- 优化：`npm test` 前置自动重链 DSH peer（新增 scripts/link-peers.mjs，build.sh 复用），peer 断链不再导致测试失败。

## 0.4.2

- 新增：NAS 地址支持 UGREENlink ID 与 `https://ug.link/<id>` 短链自动解析为设备域名；保存设置时回填完整地址。
- 新增：HTTP 请求跟随 301/302/303/307/308 重定向（最多 5 次），跨主机/端口跳转不转发 Authorization。
- 优化：裸 IPv4/IPv6 默认补 `:9443`，显式端口保留；`/desktop/?os=ugospro` 自动裁成根地址；单标签值先查本地 DNS，避免局域网主机名被误判。
- 优化：设置页副标题改为自然表述，placeholder 改用通用示例。
- 测试：新增 UGREENlink 解析、短链、重定向与端口边界用例；smoke 11 + unit 69 全绿。

## 0.4.1

- 修复：设置页固定在 720px 宽导致插件详情页上方 README/表格较宽、下方设置卡片明显偏窄。设置页现为 100% 跟随详情内容区宽度，左右边缘与上方内容对齐；加载骨架同步移除宽度上限。

## 0.4.0

- 修复：`OpenCLIClient.call` 返回 `{value, raw, headers}` 时工具层未解包，导致 `ugreen_file_list` 恒返回空列表、`ugreen_file_read` 恒返回空内容、`append` 模式退化为覆盖旧文件，同时所有工具结果携带 raw protobuf Buffer（`ugreen_app_list` 单次约 1.46MB）。现在统一解包 `value`，工具结果不再泄漏原始字节。
- 修复：`ugreen_app_install` 改用 `InstallStream` 并等待流结束，安装不再只返回受理状态；超时上限 5 分钟。
- 修复：拆分 `ugreen_file_quota`（只读查询）与 `ugreen_file_quota_set`（`filemgr_set_quota` / execute，管理员），`mode=readonly` 不再暴露可设置配额的组合工具。
- 新增：`allowedRoots` 目录白名单。文件读写、搜索、下载保存目录、配额、Compose 项目目录等都按绝对路径前缀校验；留空不额外限制。
- 新增：`confirmMode` 高风险确认。写、删、执行类工具默认经 DSH `tools/pre-execute` 审批（`ask`），可显式设为 `off`；DSH「完全权限」档（approval: never）会直接拒绝审批、不会弹窗，插件按宿主策略 fail closed。
- 新增：`accessLevel` 账号角色过滤。`admin` 注册全部工具；`user` 只注册文件、下载、全局搜索等非系统类工具，并额外隐藏共享文件夹、配额等管理员型文件工具。
- 新增：设置页「解除绑定」按钮，清除本机访问令牌和 endpoint，回收插件的 NAS 通道。
- 优化：能力探测改为设置页/「重新探测」按需触发，插件激活不再自动读取 NAS 目录或系统信息；权限未知时按可用处理，调用失败时由 NAS 403 指明缺失权限。
- 优化：`ugreen_app_list` 只保留应用 id、名称、版本、更新状态等字段，避免多语言详情撑爆上下文；`ugreen_system_info` 对不可用的设备信息接口降级，不再整次失败。
- 优化：设置页「高风险确认」的说明随「每次确认 / 直接执行」切换，放入固定高信息块，避免切换时文字长短导致布局跳动；每次确认用蓝色信息提示，直接执行用克制的琥珀色风险提示。
- 文档：移除 README 中过时的设置页截图，避免插件详情页出现过大的空白留白。
- 测试：新增 60 工具注册、返回解包、目录白名单、append 保旧、InstallStream、审批门等回归用例。

## 0.3.6

- 修复：peerDependencies 声明支持范围补上 `^0.2.2-0`，显式声明支持 DSH 0.2.2（含 0.2.2-rc/alpha 预发布），内核兼容性门禁与 npm 安装口径一致，安装/更新不再误报不兼容。

## 0.3.5

- 修复：protobuf map 类型请求字段以普通对象传入时被静默丢弃（encodeField 的数组守卫先于 map 分支执行），现在正确编码为键值对。
- 修复：文件追加写入遇到大于 8MB 的旧文件不再静默截断覆盖，改为明确报错；目标文件不存在时按新建处理；旧文件读取失败（如权限不足）不再降级为覆盖写，避免数据丢失。
- 修复：设置保存先校验 NAS 地址格式再落盘；已持久化的坏地址不再导致插件激活失败（降级为未配置，设置页可正常打开修正）。
- 修复：ids/taskIds/paths 等参数传单个字符串或数字时自动包装为数组，下载类工具不再静默丢弃非数组参数。
- 修复：ugreen_file_quota（action=set 缺 quotaGb）、ugreen_docker_check（缺端口号/目录）、ugreen_file_chtimes（时间戳全缺）给出明确错误，不再发出畸形请求。
- 修复：流式调用收到空 STATUS 帧立即正常收尾，不再依赖对端关闭码（异常关闭码不再把已完成的结果误报为中断）。
- 优化：能力探测加 10 分钟 TTL 缓存与并发单飞，设置页每次打开不再重复 8 次探测；保存配置后强制刷新。
- 优化：403 错误提示补全全部权限的中文名称映射，此前删除标签等操作只给通用提示。
- 优化：ugreen_file_read 可打印判断改用正则，大文本读取不再逐字符展开。
- 优化：User-Agent 改为读取 package.json 版本号（此前写死 0.1.0）；新增离线单元测试 test/unit.test.mjs，`npm test` 同时运行冒烟与单元测试。

## 0.3.4

- 修复：设置页截图替换为脱敏版（不含会话列表与账号信息），v0.3.3 的 npm 包已标记废弃。

## 0.3.3

- 优化：README 重写，特点前置、安装三步、明细收进附录，新增设置页截图。

## 0.3.2

- 新增：设置页头部使用插件图标。

## 0.3.1

- 新增：插件图标（icon.svg + 市场卡片用 assets/icon-180.png）。

## 0.3.0

- 新增：应用卸载 `ugreen_app_uninstall`、应用更新 `ugreen_app_update`、全局搜索 `ugreen_search`，工具总数 59，覆盖全部 70 项权限。
- 新增：OpenCLI WebSocket 流式客户端（0x01 DATA / 0x02 HALF_CLOSE / 0x03 CANCEL / 0x13 STATUS），支持服务端流式 RPC。
- 优化：设置页按官方插件设计规范重做，卡片式布局、8 个大类能力徽章、浅色/深色主题适配。
- 修复：设置页「当前插件只注册只读工具」的旧文案，以及访问令牌格式提示。

## 0.2.4

- 新增：任务指标细分、S.M.A.R.T.、容器端口/目录/GPU 检查、标签删除、应用列表，共 56 个工具。

## 0.2.3

- 优化：ug/capabilities 打开页面时同步刷新探测，避免刚重启时全部显示未知。

## 0.2.2

- 修复：ug/capabilities RPC 被同名字段遮蔽导致探测徽章不显示。

## 0.2.1

- 修复：设置页状态读取（owner 缺 hasToken 导致配置页加载失败）。
- 修复：readonly 模式按权限 operation 过滤，写/执行/删除类工具全部隐藏。

## 0.2.0

- 新增：覆盖 8 大类权限的 51 个工具（文件写入/删除/移动/标签/配额、应用启停/安装、Docker 容器与 Compose 全操作、镜像搜索与拉取、下载任务全操作、控制面板查询与账号管理）。
- 新增：令牌能力探测，NAS 端未授予的大类对应工具自动隐藏，设置页实时显示各大类授予状态。
- 新增：mode 设置（full/readonly），危险操作在工具描述带标注。

## 0.1.1

- 修复：插件页配置表单改走 ug RPC 网关。
- 新增：设置页「测试连接」按钮。

## 0.1.0

- 新增：绿联 NAS 访问令牌 + OpenCLI 只读连接器。
- 新增：文件属性、文件列表、小文件读取、存储、任务总览、Docker 列表/日志、下载任务 9 个只读工具。
- 新增：从 UGOS app 二进制提取 protobuf catalog 的工具与文档。
