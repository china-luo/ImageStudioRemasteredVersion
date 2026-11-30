# 更新日志

<details open>
<summary><strong>2026-11-30</strong> - V2.0.5 安全加固、依赖升级与工作台优化</summary>

- **网络守卫与代理安全加固**：实现完整 8 段 IPv6 / IPv4-mapped / NAT64 / 6to4 私网拦截，修复 `fc`/`fd` 公共域名误拦；收紧自定义主机白名单精确匹配与本地动态代理 DNS IP 绑定。
- **URL 导入确认与隐私收紧**：URL 导入配置改用 `#/?` fragment 并增加目标地址确认弹窗；Nginx `Referrer-Policy` 收紧为 `strict-origin-when-cross-origin`。
- **数据与性能升级**：桌面端 IPC 改用 `Uint8Array` 传输二进制；IndexedDB 连接复用；VOC 评论草稿迁至 IndexedDB 并增加 `localStorage` 配额保护；新增基于 `fflate` 的轻量化 OOXML 解析器替代 `xlsx`；缩略图回填并发锁与流式 ZIP 备份导出；Service Worker 按构建产物哈希自动轮换缓存。
- **依赖与体积优化**：升级 Electron 45.5、`fflate` 0.8.3 与 `streamdown` 2.8.1，生产依赖安全审计零漏洞；清理未挂载旧代码与冗余依赖，弹窗按需懒加载。
- **工作台体验优化**：左侧悬浮分组导航栏优化；第 1 步「商品资料」参考图上传区新增多配件上传建议提示。

</details>

<details open>
<summary><strong>2026-11-25</strong> - V2.0.4 生图请求预览与提交修复</summary>

- 「图片制作」新增生图请求预览，可在提交前查看当前图片位的模型、尺寸、最终提示词和参考图顺序；复制与预览使用同一文本。
- 单张与批量共用提示词组装。Amazon 非美国站的可见文案按目标站点语言生成；MAIN 主图的纯白背景和禁止添加营销文字规则优先于手改提示词，且不附加独立风格板。
- 商品资料或参考图顺序变更后，需重新策划或还原原资料才能继续提交。恢复历史会保留提示词修改，缺失的参考图不会被静默跳过。
- 修复排队任务受后续模型配置改动影响、重试参考图数量校验、自定义服务商遮罩映射，以及 Responses 接口原样回显时的误报。

</details>

<details open>
<summary><strong>2026-11-23</strong> - V2.0.3 工作台背景预览修复</summary>

- 「习惯配置」中的默认背景预览与实际工作台使用相同的主题样式，切换浅色或深色时同步变化。
- 移除不再使用的旧云图资源。已有自定义背景不受影响，仍可恢复默认。

</details>

<details open>
<summary><strong>2026-11-23</strong> - V2.0.2 工作台界面与数据恢复优化</summary>

- 更新工作台布局和移动端导航，支持浅色、深色和跟随系统主题。
- 新增快捷命令面板（`Ctrl+K` / `⌘K`）；修复 `Tab` 切换焦点后，按 `Enter` 可能执行错误命令的问题。
- 项目缺少参考图时仍可切换和保存；导入同一 ID 的图片后可恢复引用。跨标签页清空数据后，旧页面不会把已删除的任务或图片写回。
- 修复图片位重复提交和空选误触发批量生成的问题。恢复已取得远端任务 ID 的任务时只查询原任务，不重新提交。

</details>

<details open>
<summary><strong>2026-09-23</strong> - V2.0.1 设置隔离与标签页恢复体验修复</summary>

- 生图配置和 AI 策划配置按用途独立管理，模型、连接信息和配置指针互不覆盖。
- 自定义 OpenAI-compatible Chat / Responses 配置可直接用于 AI 策划；OpenRouter 生图配置不会误判为策划配置。
- 浏览器标签页重新激活时，首屏先恢复任务和草稿，孤立图片清理与缩略图回填改为后台执行，减少短暂卡顿。
- 增加设置配置隔离、模型字段独立和持久化恢复的端到端覆盖。

</details>

<details open>
<summary><strong>2026-09-22</strong> - V2.0.0 UI 布局重构与动态模型配置</summary>

- 重构工作台布局，围绕策划、生成、结果和项目历史组织主要工作流。
- 新增自定义工作区背景，并保留用户选择和恢复默认背景能力。
- AI 策划与模型设置支持从上游 OpenAI 兼容接口自动拉取模型列表。
- 模型目录支持手动添加和自由输入，避免被固定模型白名单限制。
- 修复动态模型拉取在本地代理中因 `Origin` 和 `/models` 路径校验导致的 403。
- 优化模型选择控件，统一为可编辑的单一输入框和应用内下拉菜单。

</details>

<details open>
<summary><strong>2026-07-06 至 2026-07-12</strong> - V1.5.0 多站点策划与主线工作流清理</summary>

- 新增 Amazon 目标站点选择，支持 US、JP、DE、FR、IT、ES，并让 AI 策划和最终生图提示词按目标站点控制可见文案语言。
- 新增图片位提示词编辑能力，AI 策划结果可在提交前按单个图片位微调，并保留隐藏提交提示词链路。
- 保留 AI 策划返回的 3 个动态风格候选作为唯一风格板来源，风格板继续结合本次策划的系列一致性说明生成。
- 新增明确尺寸请求的技术分辨率提示，降低模型输出尺寸偏离目标规格的概率。
- 新增输出图二次编辑选择，可在整图编辑和遮罩编辑之间直接选择。
- Agent 工作区和 Agent API 标记为遗留实验功能，主线输入栏不再承载 Agent 对话生成路径，相关代码改为兼容旧数据和显式遗留调用。
- 移除内置风格库、风格来源切换、预设风格选择和跨境固定风格模板，避免与 AI 动态策划风格混用。
- 移除主线输入栏中的 Agent 输出图引用、Agent 自动数量提示和停止 Agent 生成按钮，主线生成入口回归普通图片任务。
</details>

按自然周（周一至周日）整理，最新一周在最上方。每个周块可展开查看本周推送内容，提交号用于回溯具体改动。

<details open>
<summary><strong>2026-07-06 至 2026-07-12</strong> - V1.4.4 图片引用菜单体验修复</summary>

- 修复右侧输入栏参考图较多时，输入 `@图` 的图片引用候选菜单显示不全的问题。
- 图片引用候选菜单改为跟随当前输入光标显示，优先出现在 `@` 所在行下方，并在空间不足时自动限制高度和滚动。

</details>

<details>
<summary><strong>2026-06-29 至 2026-07-05</strong> - V1.4.3 VOC 导入与关于页优化</summary>

- VOC 文件导入支持 `.xlsx`，与 CSV 共用评论字段识别和本地/AI 分析流程。
- XLSX 解析按需加载，避免影响主界面首屏加载体积。
- 更新设置页“关于”说明，覆盖图片生成、Listing/A+ 策划、拆图反推、VOC 评论分析与 CSV/XLSX 导入。
- 关于页说明默认两行截断，支持悬浮查看完整内容，并可点击展开/收起。

</details>

<details>
<summary><strong>2026-06-29 至 2026-07-05</strong> - V1.4.2 VOC 修正与打赏入口</summary>

- VOC 评论分析改回 Shulex OpenAPI 实时任务路径，移除误导性的 DataHub X-Token 配置。
- VOC 板块保留独立 AI 配置和 OpenAPI Key 配置，不影响图片生成、拆图反推等既有功能。
- 顶部品牌区新增“打赏”按钮，点击后弹出微信 / 支付宝收款码，并优化桌面和移动端显示尺寸。
- 修复顶部品牌区 hover 时 JackLuo 签名不高亮的问题。
- 更新 GitHub 仓库 About 描述，覆盖 Amazon / TikTok Shop、商品图生成、A+ 策划、拆图反推、VOC 评论分析和 Windows 桌面端交付。

</details>

<details>
<summary><strong>2026-06-01 至 2026-06-07</strong> - OpenRouter、参考图压缩与策划体验</summary>

- OpenRouter 生图改走 Chat Completions 图片生成，修复普通 Images API 路径下的 404。
- OpenRouter 请求补齐 `image_config.aspect_ratio` 和 `image_config.image_size`，A+ 非 1:1 图片会映射到最接近的支持比例，减少实际输出回落到 1024 级别。
- 风格板生成新增“停止”按钮，并把停止信号接入 OpenRouter、OpenAI Images API、自定义接口和 fal 请求链路。
- 参考图请求前会压缩、控尺寸并校验负载，修复大参考图导致的 413。
- 普通生图限制为 Images API，OpenRouter 图片模型保留兼容入口，避免误用不支持生图的配置。
- README 增加在线体验说明，Windows 启动脚本会在启动前自动检查并安装依赖。
- 优化 Amazon Planner 引导、API 默认配置、图片编辑流程、A+ 策划规则、风格控制和合规提示。
- 提交：`dd63338`、`9cdecd0`、`dc5e54d`、`031069d`、`56be7df`、`bff26ca`、`7d13774`、`ed43bf5`、`73c70f4`。

</details>

<details>
<summary><strong>2026-05-25 至 2026-05-31</strong> - Amazon 策划工作流、知识规则与本地化</summary>

- 大幅更新 Amazon Planner 工作流，强化 Listing 图片和 A+ 图片的策划、选择和生成流程。
- 调整图片默认参数、历史记录字段、任务展示和分类继承逻辑。
- 更新 dev proxy、mock image API、接口兼容测试和参数兼容逻辑。
- 内置 Amazon 图片规范、附图策划逻辑和 A+ 尺寸知识文档。
- 策划接口会引用内置知识规则，提高 Listing / A+ 策划稳定性。
- 项目名称完成界面统一，同步页面标题、PWA manifest、启动脚本和界面文案。
- README 增加更完整的本地安装、启动和交付说明，历史记录搜索栏增加清理能力。
- 优化 Amazon Planner 工作流说明、Listing 图片策划模板、复制逻辑和相关测试。
- 提交：`a85312c`、`7c231bf`、`899532d`、`5cc09c4`、`0c8b9ec`、`d1de756`、`81a3fbd`、`3778620`。

</details>

<details>
<summary><strong>2026-05-18 至 2026-05-24</strong> - 项目初始化、部署配置与 A+ 模板</summary>

- 完成项目初始化，包含前端应用、图片生成、图片编辑、历史记录、设置页、PWA、代理和部署基础配置。
- 配置 GitHub Pages 工作流，并支持 main 分支推送后部署。
- 更新部署文档、安装路径说明和项目 GitHub 链接。
- 完善 README 使用说明。
- 优化 A+ Planner 模板、模块文案和任务历史展示。
- 默认关闭流式输出，降低默认配置复杂度。
- 提交：`ab63d9b`、`78ef9ea`、`3826fbc`、`ae118af`、`94c5cca`、`d929bdc`、`5860ddd`、`93f9585`、`f9198cb`。

</details>
